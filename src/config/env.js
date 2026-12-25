const dotenv = require('dotenv');

dotenv.config();

const MIN_PROD_JWT_SECRET_LENGTH = 32;

const trimTrailingSlash = (url) => (url ? url.trim().replace(/\/+$/, '') : '');

const env = {
  nodeEnv: process.env.NODE_ENV || 'development',
  port: Number(process.env.PORT) || 5000,
  mongoUri: process.env.MONGO_URI || '',
  jwtSecret: process.env.JWT_SECRET || '',
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '1d',
  adminJwtExpiresIn: process.env.ADMIN_JWT_EXPIRES_IN || '8h',
  turnstileSecret: process.env.TURNSTILE_SECRET || '',
  clientUrl: trimTrailingSlash(process.env.CLIENT_URL),
  adminUrl: trimTrailingSlash(process.env.ADMIN_URL),
  razorpay: {
    keyId: process.env.RAZORPAY_KEY_ID || '',
    keySecret: process.env.RAZORPAY_KEY_SECRET || '',
    webhookSecret: process.env.RAZORPAY_WEBHOOK_SECRET || '',
  },
  cloudinary: {
    cloudName: process.env.CLOUDINARY_CLOUD_NAME || '',
    apiKey: process.env.CLOUDINARY_API_KEY || '',
    apiSecret: process.env.CLOUDINARY_API_SECRET || '',
  },
  adminSeed: {
    email: process.env.ADMIN_EMAIL || '',
    password: process.env.ADMIN_PASSWORD || '',
    name: process.env.ADMIN_NAME || '',
  },
  email: {
    provider: (process.env.EMAIL_PROVIDER || 'brevo').trim().toLowerCase(),
    apiKey: process.env.EMAIL_API_KEY || process.env.RESEND_API_KEY || '',
    from: (process.env.EMAIL_FROM || '').trim(),
    fromName: (process.env.EMAIL_FROM_NAME || 'Food Delivery')
      .replace(/[\r\n<>"]/g, '')
      .trim(),
    testTo: (process.env.TEST_EMAIL_TO || '').trim(),
  },
  passwordResetTtlMinutes: (() => {
    const parsed = Number(process.env.PASSWORD_RESET_TOKEN_TTL_MIN);
    if (!Number.isFinite(parsed) || parsed < 5 || parsed > 60) {
      return 30;
    }
    return Math.floor(parsed);
  })(),
};

function validateJwtSecret(secret, nodeEnv) {
  if (!secret) {
    throw new Error('Missing required environment variable(s): JWT_SECRET.');
  }

  if (nodeEnv === 'production' && secret.length < MIN_PROD_JWT_SECRET_LENGTH) {
    throw new Error(
      `JWT_SECRET must be at least ${MIN_PROD_JWT_SECRET_LENGTH} characters long in production.`
    );
  }
}

function validateStartupEnv(config = env) {
  const missingRequired = [];

  if (!config.mongoUri) missingRequired.push('MONGO_URI');
  if (!config.jwtSecret) missingRequired.push('JWT_SECRET');

  if (missingRequired.length > 0) {
    throw new Error(
      `Missing required environment variable(s): ${missingRequired.join(', ')}. Please configure them in .env.`
    );
  }

  validateJwtSecret(config.jwtSecret, config.nodeEnv);

  if (
    !config.cloudinary.cloudName ||
    !config.cloudinary.apiKey ||
    !config.cloudinary.apiSecret
  ) {
    console.warn(
      '[WARN] Cloudinary credentials are not fully configured. Server will start, but image upload routes will fail until CLOUDINARY_* variables are set.'
    );
  }

  if (!config.razorpay.keyId || !config.razorpay.keySecret) {
    console.warn(
      '[WARN] Razorpay keys are not configured. Server will start, but Razorpay payment routes will fail until RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET are set.'
    );
  }

  if (!config.razorpay.webhookSecret) {
    console.warn(
      '[WARN] RAZORPAY_WEBHOOK_SECRET is not configured. Razorpay webhook verification will fail until it is set.'
    );
  }

  if (
    config.email.provider === 'brevo' &&
    (!config.email.apiKey || !config.email.from)
  ) {
    console.warn(
      '[WARN] EMAIL_PROVIDER=brevo but EMAIL_API_KEY or EMAIL_FROM is missing. Server will start, but password reset emails will not be sent until both are set.'
    );
  } else if (!config.email.apiKey || !config.email.from) {
    console.warn(
      '[WARN] EMAIL_API_KEY or EMAIL_FROM is not configured. Server will start, but password reset emails will not be sent until both are set.'
    );
  } else if (
    config.email.provider !== 'brevo' &&
    config.email.provider !== 'resend'
  ) {
    console.warn(
      `[WARN] Unsupported EMAIL_PROVIDER "${config.email.provider}". Use "brevo" or "resend".`
    );
  }
}

module.exports = {
  MIN_PROD_JWT_SECRET_LENGTH,
  env,
  validateJwtSecret,
  validateStartupEnv,
};
