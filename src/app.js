const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const compression = require('compression');
const morgan = require('morgan');
const mongoSanitize = require('express-mongo-sanitize');

const { env } = require('./config/env');
const { corsOriginValidator } = require('./config/cors');
const { sendSuccess } = require('./utils/apiResponse');
const { notFoundHandler, errorHandler } = require('./middleware/errorHandler');
const { defaultCacheControl } = require('./middleware/cacheControl');
const {
  apiRateLimiter,
  passwordResetRateLimiter,
  forgotPasswordIpLimiter,
  forgotPasswordEmailLimiter,
  changePasswordRateLimiter,
} = require('./middleware/rateLimiter');
const { protect, adminTokenOnly } = require('./middleware/auth');
const { validate } = require('./middleware/validate');
const {
  changePasswordSchema,
  forgotPasswordSchema,
  resetPasswordSchema,
  adminChangePassword,
  adminForgotPassword,
  adminResetPassword,
} = require('./controllers/authController');
const { handleWebhook } = require('./controllers/paymentController');

const authRoutes = require('./routes/authRoutes');
const vendorRoutes = require('./routes/vendorRoutes');
const productRoutes = require('./routes/productRoutes');
const orderRoutes = require('./routes/orderRoutes');
const paymentRoutes = require('./routes/paymentRoutes');

const adminAuthRoutes = require('./routes/admin/adminAuthRoutes');
const adminDashboardRoutes = require('./routes/admin/adminDashboardRoutes');
const adminVendorRoutes = require('./routes/admin/adminVendorRoutes');
const adminProductRoutes = require('./routes/admin/adminProductRoutes');
const adminOrderRoutes = require('./routes/admin/adminOrderRoutes');
const adminPaymentRoutes = require('./routes/admin/adminPaymentRoutes');
const adminUserRoutes = require('./routes/admin/adminUserRoutes');

const app = express();

// Trust first reverse proxy (Render) so rate limiters and req.ip work accurately
app.set('trust proxy', 1);
// Enable weak ETag generation for conditional GET / 304 Not Modified responses
app.set('etag', 'weak');

// Security headers (explicit Referrer-Policy: no-referrer protects reset URLs/tokens)
app.use(
  helmet({
    referrerPolicy: { policy: 'no-referrer' },
  })
);

// Tiny health check mounted BEFORE logging, rate limiters, and body parsers (zero DB call)
app.get('/health', (_req, res) => {
  res.set('Cache-Control', 'no-store');
  return sendSuccess(res, { status: 'ok' }, 'OK', 200);
});

// Gzip/Brotli compression
app.use(compression());

// Request logging (disabled during automated tests; never logs request bodies)
if (env.nodeEnv !== 'test') {
  app.use(morgan(env.nodeEnv === 'production' ? 'combined' : 'dev'));
}

// Strict CORS allowlist shared with Socket.IO (localhost allowed only in non-production)
app.use(
  cors({
    origin: corsOriginValidator,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Authorization', 'Content-Type', 'Idempotency-Key'],
    exposedHeaders: ['ETag', 'Retry-After'],
    credentials: true,
  })
);

// Default Cache-Control headers per Addendum v1.2 Section B (no-store for mutations, private no-cache for GETs)
app.use(defaultCacheControl);

// Razorpay webhook MUST be mounted BEFORE express.json(), mongoSanitize(), and apiRateLimiter
// so HMAC SHA256 signature verification runs against exact raw bytes and webhooks are never rate-limited by /api.
app.post(
  '/api/payment/webhook',
  express.raw({ type: 'application/json', limit: '100kb' }),
  handleWebhook
);

// Parse JSON and URL-encoded bodies (hard 100kb limit)
app.use(express.json({ limit: '100kb' }));
app.use(express.urlencoded({ extended: true, limit: '100kb' }));

// Prevent NoSQL operator injection ($, .)
app.use(
  mongoSanitize({
    replaceWith: '_',
  })
);

// Light global API rate limiter (300 req / 15 min per IP), excluding /health and /api/payment/webhook
app.use('/api', apiRateLimiter);

// Public & Customer routes
app.use('/api/auth', authRoutes);
app.use('/api/vendors', vendorRoutes);
app.use('/api/products', productRoutes);
app.use('/api/orders', orderRoutes);
app.use('/api/payment', paymentRoutes);

// Admin routes
app.post(
  '/api/admin/forgot-password',
  forgotPasswordIpLimiter,
  validate(forgotPasswordSchema),
  forgotPasswordEmailLimiter,
  adminForgotPassword
);
app.post(
  '/api/admin/reset-password',
  passwordResetRateLimiter,
  validate(resetPasswordSchema),
  adminResetPassword
);
app.post(
  '/api/admin/change-password',
  protect,
  adminTokenOnly,
  changePasswordRateLimiter,
  validate(changePasswordSchema),
  adminChangePassword
);
app.use('/api/admin/auth', adminAuthRoutes);
app.use('/api/admin/dashboard', adminDashboardRoutes);
app.use('/api/admin/vendors', adminVendorRoutes);
app.use('/api/admin/products', adminProductRoutes);
app.use('/api/admin/orders', adminOrderRoutes);
app.use('/api/admin/payments', adminPaymentRoutes);
app.use('/api/admin/users', adminUserRoutes);

// 404 & global error handler
app.use(notFoundHandler);
app.use(errorHandler);

module.exports = app;
