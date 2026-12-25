const { Server } = require('socket.io');
const jwt = require('jsonwebtoken');
const { env } = require('../config/env');
const { corsOriginValidator } = require('../config/cors');
const { User } = require('../models/User');

const DEFAULT_MAX_TOTAL_SOCKETS = 150;
const DEFAULT_MAX_SOCKETS_PER_IP = 3;
const DEFAULT_IDLE_TIMEOUT_MS = 2 * 60 * 1000; // 2 minutes without ping/pong
const DEFAULT_STATS_DEBOUNCE_MS = 5000; // max 1 stats:changed per 5 seconds
const CLIENT_EVENT_WINDOW_MS = 10000;
const CLIENT_EVENT_MAX_PER_WINDOW = 15;

let io = null;
let activeTotalSockets = 0;
const socketsByIp = new Map();
let statsDebounceMs = DEFAULT_STATS_DEBOUNCE_MS;
let lastStatsEmitAt = 0;
let statsDebounceTimer = null;

function normalizeIp(rawIp) {
  const cleaned = String(rawIp || '').trim().toLowerCase();
  if (!cleaned) return 'unknown';
  return cleaned.startsWith('::ffff:') ? cleaned.slice(7) : cleaned;
}

function getSocketClientIp(socket) {
  const xff = socket.handshake && socket.handshake.headers
    ? socket.handshake.headers['x-forwarded-for']
    : null;

  if (typeof xff === 'string' && xff.trim()) {
    // Matches Express "trust proxy: 1": trust the rightmost proxy-appended client IP
    const parts = xff
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean);
    if (parts.length > 0) {
      return normalizeIp(parts[parts.length - 1]);
    }
  }

  return normalizeIp(socket.handshake && socket.handshake.address);
}

function extractToken(socket) {
  const auth = (socket.handshake && socket.handshake.auth) || {};
  const raw = typeof auth.token === 'string' ? auth.token.trim() : '';
  if (!raw) return '';
  return raw.startsWith('Bearer ') ? raw.slice(7).trim() : raw;
}

function resolveId(value) {
  if (!value) return null;
  if (typeof value === 'object' && value._id) {
    return String(value._id);
  }
  return String(value);
}

function initRealtime(httpServer, options = {}) {
  if (io) {
    return io;
  }

  const maxTotalSockets = Number.isInteger(options.maxTotalSockets)
    ? options.maxTotalSockets
    : DEFAULT_MAX_TOTAL_SOCKETS;
  const maxSocketsPerIp = Number.isInteger(options.maxSocketsPerIp)
    ? options.maxSocketsPerIp
    : DEFAULT_MAX_SOCKETS_PER_IP;
  const idleTimeoutMs = Number.isInteger(options.idleTimeoutMs)
    ? options.idleTimeoutMs
    : DEFAULT_IDLE_TIMEOUT_MS;
  statsDebounceMs = Number.isInteger(options.statsDebounceMs)
    ? options.statsDebounceMs
    : DEFAULT_STATS_DEBOUNCE_MS;

  activeTotalSockets = 0;
  socketsByIp.clear();
  lastStatsEmitAt = 0;
  if (statsDebounceTimer) {
    clearTimeout(statsDebounceTimer);
    statsDebounceTimer = null;
  }

  io = new Server(httpServer, {
    path: '/socket.io',
    transports: ['websocket'],
    allowUpgrades: false,
    cors: {
      origin: corsOriginValidator,
      methods: ['GET', 'POST'],
      exposedHeaders: ['ETag', 'Retry-After'],
      credentials: true,
    },
    pingInterval: 25000,
    pingTimeout: 20000,
  });

  io.use(async (socket, next) => {
    try {
      const clientIp = getSocketClientIp(socket);

      if (activeTotalSockets >= maxTotalSockets) {
        return next(new Error('Server connection limit reached'));
      }

      const currentIpCount = socketsByIp.get(clientIp) || 0;
      if (currentIpCount >= maxSocketsPerIp) {
        return next(new Error('Too many connections from this IP'));
      }

      const auth = (socket.handshake && socket.handshake.auth) || {};
      const requestedRoom =
        typeof auth.room === 'string' ? auth.room.trim() : '';
      const token = extractToken(socket);

      if (token) {
        let decoded;
        try {
          decoded = jwt.verify(token, env.jwtSecret, { algorithms: ['HS256'] });
        } catch (_err) {
          return next(new Error('Unauthorized: Invalid or expired token'));
        }

        if (!decoded || !decoded.id) {
          return next(new Error('Unauthorized: Invalid token payload'));
        }

        // Always re-read user, role, tokenVersion & passwordChangedAt from DB so revoked/demoted tokens cannot access rooms
        const user = await User.findById(decoded.id)
          .select('_id role +tokenVersion +passwordChangedAt')
          .lean();

        if (!user) {
          return next(new Error('Unauthorized: User not found'));
        }

        const currentVersion = Number.isInteger(user.tokenVersion) ? user.tokenVersion : 0;
        const tokenVersion = Number.isInteger(decoded.tv) ? decoded.tv : 0;
        if (tokenVersion !== currentVersion) {
          return next(new Error('Unauthorized: Session expired'));
        }

        if (user.passwordChangedAt && typeof decoded.iat === 'number') {
          const changedAtSec = Math.floor(new Date(user.passwordChangedAt).getTime() / 1000);
          if (decoded.iat < changedAtSec) {
            return next(new Error('Unauthorized: Session expired'));
          }
        }

        const userId = String(user._id);

        if (requestedRoom) {
          if (requestedRoom === 'admin' && user.role !== 'admin') {
            return next(new Error('Forbidden: Admin access required'));
          }
          if (
            requestedRoom.startsWith('user:') &&
            requestedRoom !== `user:${userId}`
          ) {
            return next(new Error('Forbidden: Cannot join another user room'));
          }
          if (
            requestedRoom !== 'catalog' &&
            requestedRoom !== 'admin' &&
            requestedRoom !== `user:${userId}`
          ) {
            return next(new Error('Forbidden: Invalid room'));
          }
        }

        socket.data.user = { id: userId, role: user.role };
      } else {
        // Anonymous clients can only subscribe to public catalog updates
        if (requestedRoom && requestedRoom !== 'catalog') {
          return next(
            new Error('Unauthorized: Authentication required for this room')
          );
        }
        socket.data.user = null;
      }

      socket.data.clientIp = clientIp;
      return next();
    } catch (_err) {
      return next(new Error('Unauthorized'));
    }
  });

  io.on('connection', (socket) => {
    const clientIp = socket.data.clientIp || getSocketClientIp(socket);
    const currentIpCount = socketsByIp.get(clientIp) || 0;

    // Final synchronous cap guard against parallel handshake bursts
    if (
      activeTotalSockets >= maxTotalSockets ||
      currentIpCount >= maxSocketsPerIp
    ) {
      socket.disconnect(true);
      return;
    }

    activeTotalSockets += 1;
    socketsByIp.set(clientIp, currentIpCount + 1);

    // Server-assigned rooms only (clients can never elevate or join arbitrary rooms)
    socket.join('catalog');
    if (socket.data.user) {
      if (socket.data.user.role === 'admin') {
        socket.join('admin');
      } else if (socket.data.user.role === 'user') {
        socket.join(`user:${socket.data.user.id}`);
      }
    }

    // Rate-limit client-emitted events and ignore everything the client sends
    let clientEventWindowStart = Date.now();
    let clientEventCount = 0;
    socket.use((_packet, next) => {
      const now = Date.now();
      if (now - clientEventWindowStart >= CLIENT_EVENT_WINDOW_MS) {
        clientEventWindowStart = now;
        clientEventCount = 0;
      }
      clientEventCount += 1;
      if (clientEventCount > CLIENT_EVENT_MAX_PER_WINDOW) {
        socket.disconnect(true);
        return;
      }
      // Drop/ignore client events (do not pass to any handlers)
      next(new Error('Client events are ignored'));
    });

    // Drop idle sockets after 2 minutes without ping/pong activity
    let idleTimer = null;
    const resetIdleTimer = () => {
      if (idleTimer) {
        clearTimeout(idleTimer);
      }
      idleTimer = setTimeout(() => {
        socket.disconnect(true);
      }, idleTimeoutMs);
      if (typeof idleTimer.unref === 'function') {
        idleTimer.unref();
      }
    };

    resetIdleTimer();

    const onConnPacket = (packet) => {
      if (packet && (packet.type === 'pong' || packet.type === 'ping')) {
        resetIdleTimer();
      }
    };

    if (socket.conn && typeof socket.conn.on === 'function') {
      socket.conn.on('packet', onConnPacket);
    }

    let released = false;
    socket.once('disconnect', () => {
      if (idleTimer) {
        clearTimeout(idleTimer);
        idleTimer = null;
      }
      if (socket.conn && typeof socket.conn.off === 'function') {
        socket.conn.off('packet', onConnPacket);
      }
      if (!released) {
        released = true;
        activeTotalSockets = Math.max(0, activeTotalSockets - 1);
        const remaining = (socketsByIp.get(clientIp) || 1) - 1;
        if (remaining <= 0) {
          socketsByIp.delete(clientIp);
        } else {
          socketsByIp.set(clientIp, remaining);
        }
      }
    });
  });

  return io;
}

async function closeRealtime() {
  if (statsDebounceTimer) {
    clearTimeout(statsDebounceTimer);
    statsDebounceTimer = null;
  }
  lastStatsEmitAt = 0;
  activeTotalSockets = 0;
  socketsByIp.clear();

  if (!io) return;

  const instance = io;
  io = null;
  instance.disconnectSockets(true);
  await new Promise((resolve) => {
    instance.close(() => resolve());
  });
}

function getIO() {
  return io;
}

function resetStatsDebounce() {
  if (statsDebounceTimer) {
    clearTimeout(statsDebounceTimer);
    statsDebounceTimer = null;
  }
  lastStatsEmitAt = 0;
}

function emitCatalogChanged({ entity, action, id, vendorId } = {}) {
  if (!io || !entity || !action || !id) return;

  const payload = {
    entity,
    action,
    id: resolveId(id),
    ...(vendorId ? { vendorId: resolveId(vendorId) } : {}),
    ts: Date.now(),
  };

  io.to('catalog').emit('catalog:changed', payload);
}

function emitOrderNew(orderId) {
  if (!io || !orderId) return;

  io.to('admin').emit('order:new', {
    orderId: resolveId(orderId),
    ts: Date.now(),
  });
}

function emitOrderUpdated({ orderId, userId, status, paymentStatus } = {}) {
  if (!io || !orderId) return;

  const payload = {
    orderId: resolveId(orderId),
    status,
    paymentStatus,
    ts: Date.now(),
  };

  const resolvedUserId = resolveId(userId);
  const emitter = resolvedUserId
    ? io.to('admin').to(`user:${resolvedUserId}`)
    : io.to('admin');

  emitter.emit('order:updated', payload);
}

function emitStatsChanged() {
  if (!io) return;

  const now = Date.now();
  const elapsed = now - lastStatsEmitAt;

  if (elapsed >= statsDebounceMs) {
    if (statsDebounceTimer) {
      clearTimeout(statsDebounceTimer);
      statsDebounceTimer = null;
    }
    lastStatsEmitAt = now;
    io.to('admin').emit('stats:changed', { ts: now });
    return;
  }

  if (!statsDebounceTimer) {
    const delay = Math.max(1, statsDebounceMs - elapsed);
    statsDebounceTimer = setTimeout(() => {
      statsDebounceTimer = null;
      if (!io) return;
      lastStatsEmitAt = Date.now();
      io.to('admin').emit('stats:changed', { ts: lastStatsEmitAt });
    }, delay);

    if (typeof statsDebounceTimer.unref === 'function') {
      statsDebounceTimer.unref();
    }
  }
}

function disconnectUserSockets(userId) {
  if (!io || !userId) return 0;

  const targetId = resolveId(userId);
  let disconnected = 0;

  for (const socket of io.sockets.sockets.values()) {
    if (socket.data && socket.data.user && socket.data.user.id === targetId) {
      socket.disconnect(true);
      disconnected += 1;
    }
  }

  return disconnected;
}

module.exports = {
  DEFAULT_MAX_TOTAL_SOCKETS,
  DEFAULT_MAX_SOCKETS_PER_IP,
  DEFAULT_IDLE_TIMEOUT_MS,
  DEFAULT_STATS_DEBOUNCE_MS,
  initRealtime,
  closeRealtime,
  getIO,
  resetStatsDebounce,
  disconnectUserSockets,
  emitCatalogChanged,
  emitOrderNew,
  emitOrderUpdated,
  emitStatsChanged,
};
