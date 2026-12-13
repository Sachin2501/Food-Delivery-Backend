const crypto = require('crypto');
const { LoginLockout } = require('../models/LoginLockout');

const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const LOCKOUT_DURATION_MS = 15 * 60 * 1000; // 15 minutes

function normalizeClientIp(rawIp) {
  const cleaned = String(rawIp || '').trim().toLowerCase();
  if (!cleaned) return 'unknown';
  return cleaned.startsWith('::ffff:') ? cleaned.slice(7) : cleaned;
}

function buildLockoutKeyHash(normalizedEmail, clientIp) {
  const email = String(normalizedEmail || '').trim().toLowerCase();
  const ip = normalizeClientIp(clientIp);
  return crypto.createHash('sha256').update(`${email}|${ip}`).digest('hex');
}

async function getEmailLockStatus(normalizedEmail, clientIp) {
  const now = new Date();
  const keyHash = buildLockoutKeyHash(normalizedEmail, clientIp);
  const record = await LoginLockout.findOne({ keyHash })
    .select('failedAttempts windowStart lockedUntil')
    .lean();

  if (!record || !record.lockedUntil) {
    return { isLocked: false, retryAfterSeconds: 0 };
  }

  const remainingMs = new Date(record.lockedUntil).getTime() - now.getTime();
  if (remainingMs > 0) {
    return {
      isLocked: true,
      retryAfterSeconds: Math.max(1, Math.ceil(remainingMs / 1000)),
    };
  }

  return { isLocked: false, retryAfterSeconds: 0 };
}

async function recordFailedLoginAttempt(normalizedEmail, clientIp) {
  const now = new Date();
  const keyHash = buildLockoutKeyHash(normalizedEmail, clientIp);
  const existing = await LoginLockout.findOne({ keyHash }).lean();

  const windowExpired =
    !existing ||
    !existing.windowStart ||
    now.getTime() - new Date(existing.windowStart).getTime() >= LOCKOUT_WINDOW_MS ||
    (existing.lockedUntil && new Date(existing.lockedUntil).getTime() <= now.getTime());

  const nextAttempts = windowExpired ? 1 : (existing.failedAttempts || 0) + 1;
  const windowStart = windowExpired ? now : new Date(existing.windowStart);
  const shouldLock = nextAttempts >= MAX_FAILED_ATTEMPTS;
  const lockedUntil = shouldLock
    ? new Date(now.getTime() + LOCKOUT_DURATION_MS)
    : null;
  const expiresAt = lockedUntil || new Date(windowStart.getTime() + LOCKOUT_WINDOW_MS);

  await LoginLockout.findOneAndUpdate(
    { keyHash },
    {
      $set: {
        keyHash,
        failedAttempts: nextAttempts,
        windowStart,
        lockedUntil,
        expiresAt,
      },
    },
    { upsert: true, new: true }
  ).lean();

  return {
    failedAttempts: nextAttempts,
    isLocked: shouldLock,
    retryAfterSeconds: shouldLock ? Math.ceil(LOCKOUT_DURATION_MS / 1000) : 0,
  };
}

async function clearFailedLoginAttempts(normalizedEmail, clientIp) {
  const keyHash = buildLockoutKeyHash(normalizedEmail, clientIp);
  await LoginLockout.deleteOne({ keyHash });
}

module.exports = {
  MAX_FAILED_ATTEMPTS,
  LOCKOUT_WINDOW_MS,
  LOCKOUT_DURATION_MS,
  normalizeClientIp,
  buildLockoutKeyHash,
  getEmailLockStatus,
  recordFailedLoginAttempt,
  clearFailedLoginAttempts,
};
