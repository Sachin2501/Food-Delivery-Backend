const { env } = require('./env');

// Strict CORS allowlist shared by Express HTTP API and Socket.IO
// (localhost is allowed only in non-production environments)
const allowedOrigins = new Set(
  [
    ...(env.nodeEnv !== 'production'
      ? ['http://localhost:3000', 'http://localhost:5173']
      : []),
    env.clientUrl,
    env.adminUrl,
  ].filter(Boolean)
);

function corsOriginValidator(origin, callback) {
  // Allow non-browser requests (curl, Postman, Razorpay webhooks, Render health checks, test clients)
  if (!origin) return callback(null, true);

  const normalizedOrigin = String(origin).replace(/\/+$/, '');
  if (allowedOrigins.has(normalizedOrigin)) {
    return callback(null, true);
  }

  return callback(new Error(`CORS blocked for origin: ${origin}`));
}

module.exports = {
  allowedOrigins,
  corsOriginValidator,
};
