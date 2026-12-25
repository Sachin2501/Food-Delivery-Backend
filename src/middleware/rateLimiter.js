const crypto = require('crypto');
const { rateLimit, MemoryStore } = require('express-rate-limit');
const { sendError } = require('../utils/apiResponse');

const skipInTest = () =>
  process.env.NODE_ENV === 'test' && process.env.ENABLE_RATE_LIMIT_IN_TEST !== 'true';

function setRetryAfter(req, res, fallbackSeconds) {
  const resetTime = req.rateLimit && req.rateLimit.resetTime;
  const seconds = resetTime
    ? Math.max(1, Math.ceil((resetTime.getTime() - Date.now()) / 1000))
    : fallbackSeconds;
  res.set('Retry-After', String(seconds));
}

const stores = [];

function createLimiter({
  windowMs,
  max,
  message,
  fallbackRetrySeconds,
  keyGenerator,
}) {
  const store = new MemoryStore();
  stores.push(store);

  return rateLimit({
    windowMs,
    max,
    store,
    standardHeaders: true,
    legacyHeaders: false,
    skip: skipInTest,
    keyGenerator,
    validate: { xForwardedForHeader: false, default: true },
    handler(req, res) {
      setRetryAfter(req, res, fallbackRetrySeconds);
      return sendError(res, message, 429, []);
    },
  });
}

// POST /api/auth/register: max 5 per hour per IP AND 20 per day per IP
const registerHourlyLimiter = createLimiter({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 5,
  fallbackRetrySeconds: 3600,
  message: 'Too many registration attempts. Please try again after an hour.',
});

const registerDailyLimiter = createLimiter({
  windowMs: 24 * 60 * 60 * 1000, // 24 hours
  max: 20,
  fallbackRetrySeconds: 86400,
  message: 'Daily registration limit reached. Please try again tomorrow.',
});

// POST /api/auth/login and POST /api/admin/auth/login: max 10 per 15 min per IP
const loginRateLimiter = createLimiter({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 10,
  fallbackRetrySeconds: 900,
  message: 'Too many login attempts. Please try again after 15 minutes.',
});

// Forgot/reset password endpoints: max 5 per 15 min per IP
const passwordResetRateLimiter = createLimiter({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 5,
  fallbackRetrySeconds: 900,
  message: 'Too many password reset requests. Please try again after 15 minutes.',
});

// Forgot password: max 3 per hour per IP
const forgotPasswordIpLimiter = createLimiter({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 3,
  fallbackRetrySeconds: 3600,
  message: 'Too many password reset requests. Please try again after an hour.',
});

// Forgot password: max 3 per hour per email (hashed key so raw emails are not retained in memory)
const forgotPasswordEmailLimiter = createLimiter({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 3,
  fallbackRetrySeconds: 3600,
  keyGenerator: (req) => {
    const rawEmail =
      req.body && typeof req.body.email === 'string'
        ? req.body.email.trim().toLowerCase()
        : '';
    if (!rawEmail) return `ip:${req.ip}`;
    return `email:${crypto.createHash('sha256').update(rawEmail).digest('hex')}`;
  },
  message: 'Too many password reset requests. Please try again after an hour.',
});

// Change password: max 5 per hour per authenticated user
const changePasswordRateLimiter = createLimiter({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 5,
  fallbackRetrySeconds: 3600,
  keyGenerator: (req) => (req.user && req.user._id ? `user:${req.user._id}` : req.ip),
  message: 'Too many password change attempts. Please try again after an hour.',
});

// POST /api/orders: max 10 per hour per authenticated user
const orderRateLimiter = createLimiter({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 10,
  fallbackRetrySeconds: 3600,
  keyGenerator: (req) => (req.user && req.user._id ? `user:${req.user._id}` : req.ip),
  message: 'Too many orders placed recently. Please try again later.',
});

// Admin uploads (vendors/products POST & PUT): max 30 per hour per admin
const adminUploadRateLimiter = createLimiter({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 30,
  fallbackRetrySeconds: 3600,
  keyGenerator: (req) => (req.user && req.user._id ? `admin:${req.user._id}` : req.ip),
  message: 'Too many admin upload requests. Please try again after an hour.',
});

// Light global API limiter: max 300 per 15 min per IP (excludes /health and webhook)
const apiRateLimiter = createLimiter({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 300,
  fallbackRetrySeconds: 900,
  message: 'Too many requests. Please slow down and try again shortly.',
});

async function resetRateLimiters() {
  await Promise.all(stores.map((store) => store.resetAll()));
}

module.exports = {
  registerHourlyLimiter,
  registerDailyLimiter,
  loginRateLimiter,
  passwordResetRateLimiter,
  forgotPasswordIpLimiter,
  forgotPasswordEmailLimiter,
  changePasswordRateLimiter,
  orderRateLimiter,
  adminUploadRateLimiter,
  apiRateLimiter,
  resetRateLimiters,
};
