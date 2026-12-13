const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const Joi = require('joi');
const { env } = require('../config/env');
const disposableDomains = require('../config/disposableDomains.json');
const commonPasswords = require('../config/commonPasswords.json');
const { User } = require('../models/User');
const { AppError, sendSuccess, sendError } = require('../utils/apiResponse');
const {
  getEmailLockStatus,
  recordFailedLoginAttempt,
  clearFailedLoginAttempts,
} = require('../utils/loginLockout');
const asyncHandler = require('../utils/asyncHandler');

const MIN_FORM_FILL_MS = 2000;
const MAX_FUTURE_CLOCK_SKEW_MS = 5000;
const INVALID_CREDENTIALS_MESSAGE = 'Invalid email or password';
const LOCKED_ACCOUNT_MESSAGE =
  'Too many failed attempts. Please try again in 15 minutes.';

// Precomputed valid bcrypt hash so unknown/locked emails still take constant bcrypt compare time
const DUMMY_PASSWORD_HASH = bcrypt.hashSync(
  'constant_time_dummy_password_sentinel_v12',
  10
);

const DISPOSABLE_DOMAIN_SET = new Set(
  disposableDomains.map((d) => String(d).trim().toLowerCase()).filter(Boolean)
);

const COMMON_PASSWORD_SET = new Set(
  commonPasswords.map((p) => String(p).trim().toLowerCase()).filter(Boolean)
);

const registerSchema = Joi.object({
  username: Joi.string().trim().min(2).max(60).required(),
  email: Joi.string()
    .trim()
    .lowercase()
    .email({ tlds: { allow: false } })
    .max(254)
    .required(),
  password: Joi.string().min(8).max(128).required().messages({
    'string.min': 'Password must be at least 8 characters long',
  }),
  hp: Joi.string().allow('').max(200).optional(),
  formTs: Joi.number().optional(),
  turnstileToken: Joi.string().trim().allow('').max(2048).optional(),
});

const loginSchema = Joi.object({
  email: Joi.string()
    .trim()
    .lowercase()
    .email({ tlds: { allow: false } })
    .max(254)
    .required(),
  password: Joi.string().min(1).max(128).required(),
});

function normalizeEmail(rawEmail) {
  return String(rawEmail || '').trim().toLowerCase();
}

function isDisposableEmail(normalizedEmail) {
  const parts = normalizedEmail.split('@');
  if (parts.length !== 2) return false;
  const domain = parts[1].toLowerCase();
  if (DISPOSABLE_DOMAIN_SET.has(domain)) return true;

  // Also block subdomains of listed disposable domains (e.g. sub.mailinator.com)
  for (const blocked of DISPOSABLE_DOMAIN_SET) {
    if (domain.endsWith(`.${blocked}`)) {
      return true;
    }
  }
  return false;
}

function isCommonPassword(password) {
  return COMMON_PASSWORD_SET.has(String(password || '').trim().toLowerCase());
}

async function verifyTurnstileToken(token, remoteIp) {
  const secret = process.env.TURNSTILE_SECRET || env.turnstileSecret;
  if (!secret) {
    return true;
  }

  if (!token || !String(token).trim()) {
    throw new AppError('Human verification is required.', 400, [
      { field: 'turnstileToken', message: 'Turnstile verification token is required' },
    ]);
  }

  let response;
  try {
    const body = new URLSearchParams({
      secret,
      response: String(token).trim(),
      ...(remoteIp ? { remoteip: remoteIp } : {}),
    });

    response = await fetch(
      'https://challenges.cloudflare.com/turnstile/v0/siteverify',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
      }
    );
  } catch (_err) {
    throw new AppError('Human verification service unavailable. Please try again.', 503);
  }

  if (!response.ok) {
    throw new AppError('Human verification failed. Please try again.', 400, [
      { field: 'turnstileToken', message: 'Verification failed' },
    ]);
  }

  const payload = await response.json();
  if (!payload || payload.success !== true) {
    throw new AppError('Human verification failed. Please try again.', 400, [
      { field: 'turnstileToken', message: 'Invalid verification token' },
    ]);
  }

  return true;
}

function signCustomerToken(user) {
  return jwt.sign(
    { id: String(user._id), role: user.role },
    env.jwtSecret,
    { expiresIn: env.jwtExpiresIn }
  );
}

function signAdminToken(user) {
  return jwt.sign(
    { id: String(user._id), role: 'admin' },
    env.jwtSecret,
    { expiresIn: env.adminJwtExpiresIn }
  );
}

function formatUser(user) {
  return {
    id: String(user._id),
    username: user.username,
    email: user.email,
    role: user.role,
  };
}

function formatAdmin(user) {
  return {
    id: String(user._id),
    name: user.username,
    email: user.email,
    role: 'admin',
  };
}

const register = asyncHandler(async (req, res) => {
  const { username, email, password, hp, formTs, turnstileToken } = req.body;

  // 1. Honeypot check: bots fill hidden hp field
  if (typeof hp === 'string' && hp.trim().length > 0) {
    throw new AppError('Registration could not be completed.', 400);
  }

  // 2. Minimum form fill time check (>= 2 seconds) when formTs is supplied
  if (formTs !== undefined && formTs !== null) {
    const elapsedMs = Date.now() - Number(formTs);
    if (
      !Number.isFinite(elapsedMs) ||
      elapsedMs < MIN_FORM_FILL_MS ||
      Number(formTs) > Date.now() + MAX_FUTURE_CLOCK_SKEW_MS
    ) {
      throw new AppError(
        'Please wait a moment before submitting the registration form.',
        400,
        [{ field: 'formTs', message: 'Form submitted too quickly' }]
      );
    }
  }

  // 3. Optional Cloudflare Turnstile verification (active only when TURNSTILE_SECRET is set)
  await verifyTurnstileToken(turnstileToken, req.ip);

  // 4. Email normalization + disposable email rejection
  const normalizedEmail = normalizeEmail(email);
  if (isDisposableEmail(normalizedEmail)) {
    throw new AppError('Please use a permanent email address to register.', 400, [
      { field: 'email', message: 'Disposable email addresses are not allowed' },
    ]);
  }

  // 5. Common password rejection
  if (isCommonPassword(password)) {
    throw new AppError('Please choose a stronger password.', 400, [
      { field: 'password', message: 'This password is too common' },
    ]);
  }

  const existing = await User.exists({ email: normalizedEmail });
  if (existing) {
    throw new AppError('Email is already registered', 409, [
      { field: 'email', message: 'An account with this email already exists' },
    ]);
  }

  const passwordHash = await bcrypt.hash(password, 10);

  // Public registration always creates a customer ("user") account
  const user = await User.create({
    username,
    email: normalizedEmail,
    passwordHash,
    role: 'user',
  });

  const token = signCustomerToken(user);

  return sendSuccess(
    res,
    { token, user: formatUser(user) },
    'Registration successful',
    201
  );
});

async function authenticateCredentials({
  rawEmail,
  password,
  clientIp,
  requireAdmin,
  res,
}) {
  const normalizedEmail = normalizeEmail(rawEmail);

  // Check lockout status (email + IP hash) and fetch user in parallel
  const [lockStatus, user] = await Promise.all([
    getEmailLockStatus(normalizedEmail, clientIp),
    User.findOne({ email: normalizedEmail })
      .select('_id username email role +passwordHash')
      .lean(),
  ]);

  // Always execute bcrypt.compare (constant-time defense against email enumeration)
  const hashToCompare =
    user && user.passwordHash ? user.passwordHash : DUMMY_PASSWORD_HASH;
  const isPasswordMatch = await bcrypt.compare(password, hashToCompare);

  // Locked (email + IP) always returns 429 + Retry-After with the same message whether email exists or not
  if (lockStatus.isLocked) {
    res.set('Retry-After', String(lockStatus.retryAfterSeconds));
    return { locked: true };
  }

  const isAuthorizedRole = !requireAdmin || (user && user.role === 'admin');
  if (!user || !isPasswordMatch || !isAuthorizedRole) {
    await recordFailedLoginAttempt(normalizedEmail, clientIp);
    throw new AppError(INVALID_CREDENTIALS_MESSAGE, 401);
  }

  await clearFailedLoginAttempts(normalizedEmail, clientIp);
  return { locked: false, user };
}

const login = asyncHandler(async (req, res) => {
  const { email, password } = req.body;

  const result = await authenticateCredentials({
    rawEmail: email,
    password,
    clientIp: req.ip,
    requireAdmin: false,
    res,
  });

  if (result.locked) {
    return sendError(res, LOCKED_ACCOUNT_MESSAGE, 429, []);
  }

  const token = signCustomerToken(result.user);

  return sendSuccess(
    res,
    { token, user: formatUser(result.user) },
    'Login successful',
    200
  );
});

const getMe = asyncHandler(async (req, res) => {
  return sendSuccess(res, { user: formatUser(req.user) }, 'OK', 200);
});

const adminLogin = asyncHandler(async (req, res) => {
  const { email, password } = req.body;

  const result = await authenticateCredentials({
    rawEmail: email,
    password,
    clientIp: req.ip,
    requireAdmin: true,
    res,
  });

  if (result.locked) {
    return sendError(res, LOCKED_ACCOUNT_MESSAGE, 429, []);
  }

  const token = signAdminToken(result.user);

  return sendSuccess(
    res,
    { token, admin: formatAdmin(result.user) },
    'Admin login successful',
    200
  );
});

const getAdminMe = asyncHandler(async (req, res) => {
  return sendSuccess(res, { admin: formatAdmin(req.user) }, 'OK', 200);
});

module.exports = {
  registerSchema,
  loginSchema,
  register,
  login,
  getMe,
  adminLogin,
  getAdminMe,
};
