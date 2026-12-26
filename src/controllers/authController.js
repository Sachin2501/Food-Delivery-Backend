const crypto = require('crypto');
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
const {
  sendPasswordResetEmail,
  sendPasswordChangedConfirmationEmail,
} = require('../utils/email');
const { disconnectUserSockets } = require('../realtime');
const asyncHandler = require('../utils/asyncHandler');

const MIN_FORM_FILL_MS = 2000;
const MAX_FUTURE_CLOCK_SKEW_MS = 5000;
const INVALID_CREDENTIALS_MESSAGE = 'Invalid email or password';
const FORGOT_PASSWORD_MESSAGE =
  'If an account with that email exists, a password reset link has been sent.';
const INVALID_RESET_TOKEN_MESSAGE = 'Invalid or expired reset link';
const EXPIRED_RESET_TOKEN_MESSAGE = 'Reset link has expired';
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

const strongNewPasswordField = Joi.string()
  .min(8)
  .max(128)
  .custom((value, helpers) => {
    if (Buffer.byteLength(value, 'utf8') > 72) {
      return helpers.error('string.maxBytes');
    }
    if (!/[a-zA-Z]/.test(value) || !/[0-9]/.test(value)) {
      return helpers.error('string.alphanumMix');
    }
    return value;
  }, 'password complexity and bcrypt 72-byte limit')
  .required()
  .messages({
    'string.min': 'Password must be at least 8 characters long',
    'string.maxBytes': 'Password must not exceed 72 bytes',
    'string.alphanumMix': 'Password must contain both letters and numbers',
  });

const changePasswordSchema = Joi.object({
  currentPassword: Joi.string().min(1).max(128).required(),
  newPassword: strongNewPasswordField,
});

const forgotPasswordSchema = Joi.object({
  email: Joi.string()
    .trim()
    .lowercase()
    .email({ tlds: { allow: false } })
    .max(254)
    .required(),
  hp: Joi.string().allow('').max(200).optional(),
  formTs: Joi.number().optional(),
  turnstileToken: Joi.string().trim().allow('').max(2048).optional(),
});

const resetPasswordSchema = Joi.object({
  token: Joi.string()
    .trim()
    .pattern(/^[a-f0-9]{64}$/i)
    .required()
    .messages({
      'string.pattern.base': INVALID_RESET_TOKEN_MESSAGE,
      'any.required': INVALID_RESET_TOKEN_MESSAGE,
      'string.empty': INVALID_RESET_TOKEN_MESSAGE,
    }),
  newPassword: strongNewPasswordField.optional(),
  password: strongNewPasswordField.optional(),
})
  .or('newPassword', 'password')
  .messages({
    'object.missing': 'newPassword is required',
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

function getUserTokenVersion(user) {
  return Number.isInteger(user && user.tokenVersion) ? user.tokenVersion : 0;
}

function signCustomerToken(user) {
  return jwt.sign(
    { id: String(user._id), role: user.role, tv: getUserTokenVersion(user) },
    env.jwtSecret,
    { expiresIn: env.jwtExpiresIn, algorithm: 'HS256' }
  );
}

function signAdminToken(user) {
  return jwt.sign(
    { id: String(user._id), role: 'admin', tv: getUserTokenVersion(user) },
    env.jwtSecret,
    { expiresIn: env.adminJwtExpiresIn, algorithm: 'HS256' }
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
      .select('_id username email role +tokenVersion +passwordHash')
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

async function handleChangePassword({
  req,
  res,
  requireAdmin,
  signToken,
  formatAccount,
  accountKey,
}) {
  const { currentPassword, newPassword } = req.body;
  const userId = req.user && req.user._id;
  const fallbackEmail = normalizeEmail(req.user && req.user.email);

  const [lockStatus, user] = await Promise.all([
    getEmailLockStatus(fallbackEmail, req.ip),
    User.findById(userId)
      .select('_id username email role +tokenVersion +passwordHash')
      .lean(),
  ]);

  // Always execute bcrypt.compare (constant-time defense even when account/hash is missing)
  const hashToCompare =
    user && user.passwordHash ? user.passwordHash : DUMMY_PASSWORD_HASH;
  const isPasswordMatch = await bcrypt.compare(currentPassword, hashToCompare);

  const normalizedEmail = user ? normalizeEmail(user.email) : fallbackEmail;

  if (lockStatus.isLocked) {
    res.set('Retry-After', String(lockStatus.retryAfterSeconds));
    return sendError(res, LOCKED_ACCOUNT_MESSAGE, 429, []);
  }

  const isAuthorizedRole = !requireAdmin || (user && user.role === 'admin');
  if (!user || !isPasswordMatch || !isAuthorizedRole) {
    await recordFailedLoginAttempt(normalizedEmail, req.ip);
    throw new AppError(INVALID_CREDENTIALS_MESSAGE, 401);
  }

  if (newPassword === currentPassword) {
    throw new AppError(
      'New password must be different from your current password.',
      400,
      [{ field: 'newPassword', message: 'Must differ from current password' }]
    );
  }

  if (isCommonPassword(newPassword)) {
    throw new AppError('Please choose a stronger password.', 400, [
      { field: 'newPassword', message: 'This password is too common' },
    ]);
  }

  if (newPassword.trim().toLowerCase() === normalizedEmail) {
    throw new AppError('Please choose a stronger password.', 400, [
      { field: 'newPassword', message: 'Password cannot match your email address' },
    ]);
  }

  const newPasswordHash = await bcrypt.hash(newPassword, 10);

  const updatedUser = await User.findByIdAndUpdate(
    user._id,
    {
      $set: {
        passwordHash: newPasswordHash,
        passwordChangedAt: new Date(),
      },
      $inc: {
        tokenVersion: 1,
      },
    },
    { new: true }
  )
    .select('_id username email role +tokenVersion')
    .lean();

  if (!updatedUser) {
    throw new AppError(INVALID_CREDENTIALS_MESSAGE, 401);
  }

  await clearFailedLoginAttempts(normalizedEmail, req.ip);
  disconnectUserSockets(updatedUser._id);

  // Best-effort confirmation email (never logs passwords, tokens, or full bodies)
  try {
    await sendPasswordChangedConfirmationEmail({
      to: updatedUser.email,
      isAdmin: updatedUser.role === 'admin',
    });
  } catch (err) {
    logSafeEmailError('password-changed confirmation email', err);
  }

  const token =
    updatedUser.role === 'admin'
      ? signAdminToken(updatedUser)
      : signToken(updatedUser);

  return sendSuccess(
    res,
    { token, [accountKey]: formatAccount(updatedUser) },
    'Password changed successfully',
    200
  );
}

const changePassword = asyncHandler(async (req, res) =>
  handleChangePassword({
    req,
    res,
    requireAdmin: false,
    signToken: signCustomerToken,
    formatAccount: formatUser,
    accountKey: 'user',
  })
);

const adminChangePassword = asyncHandler(async (req, res) =>
  handleChangePassword({
    req,
    res,
    requireAdmin: true,
    signToken: signAdminToken,
    formatAccount: formatAdmin,
    accountKey: 'admin',
  })
);

function hashResetToken(rawToken) {
  return crypto
    .createHash('sha256')
    .update(String(rawToken || '').trim().toLowerCase())
    .digest('hex');
}

function logSafeEmailError(context, err) {
  const parts = [`[WARN] Failed to send ${context}:`];
  if (err && typeof err.statusCode === 'number') {
    parts.push(`HTTP ${err.statusCode}`);
  }
  if (err && err.providerCode) {
    parts.push(`code=${err.providerCode}`);
  }
  if (err && err.providerMessage) {
    parts.push(`message=${err.providerMessage}`);
  } else if (err && err.code === 'TIMEOUT') {
    parts.push('timeout');
  } else if (err && err.message) {
    parts.push(String(err.message).slice(0, 120));
  } else {
    parts.push('Unknown error');
  }
  console.error(parts.join(' '));
}

async function handleForgotPassword({ req, res, requireAdmin, resetBaseUrl }) {
  const { email, hp, formTs, turnstileToken } = req.body;

  // 1. Honeypot check: return generic success message without leaking behavior
  if (typeof hp === 'string' && hp.trim().length > 0) {
    return sendSuccess(res, {}, FORGOT_PASSWORD_MESSAGE, 200);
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
        'Please wait a moment before submitting the request.',
        400,
        [{ field: 'formTs', message: 'Form submitted too quickly' }]
      );
    }
  }

  // 3. Optional Cloudflare Turnstile verification (active only when TURNSTILE_SECRET is set)
  await verifyTurnstileToken(turnstileToken, req.ip);

  const normalizedEmail = normalizeEmail(email);
  const user = await User.findOne({ email: normalizedEmail })
    .select('_id email role')
    .lean();

  const expectedRole = requireAdmin ? 'admin' : 'user';

  // Always return the exact same 200 message and do similar async work for unknown/wrong-role accounts
  if (!user || user.role !== expectedRole) {
    await bcrypt.compare('timing_normalization_probe', DUMMY_PASSWORD_HASH);
    return sendSuccess(res, {}, FORGOT_PASSWORD_MESSAGE, 200);
  }

  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashResetToken(rawToken);
  const ttlMinutes = env.passwordResetTtlMinutes || 30;
  const expiresAt = new Date(Date.now() + ttlMinutes * 60 * 1000);

  await User.findByIdAndUpdate(user._id, {
    $set: {
      passwordResetTokenHash: tokenHash,
      passwordResetExpiresAt: expiresAt,
    },
  });

  try {
    await sendPasswordResetEmail({
      to: user.email,
      resetBaseUrl,
      rawToken,
      expiresInMinutes: ttlMinutes,
      isAdmin: requireAdmin,
    });
  } catch (err) {
    logSafeEmailError('password reset email', err);
  }

  return sendSuccess(res, {}, FORGOT_PASSWORD_MESSAGE, 200);
}

async function handleResetPassword({ req, res, requireAdmin }) {
  const { token } = req.body;
  const newPassword = req.body.newPassword || req.body.password;
  if (!token || !newPassword) {
    throw new AppError(
      !token ? INVALID_RESET_TOKEN_MESSAGE : 'newPassword is required',
      400
    );
  }
  const tokenHash = hashResetToken(token);
  const now = new Date();

  const user = await User.findOne({
    passwordResetTokenHash: tokenHash,
  })
    .select('_id email role +passwordResetExpiresAt')
    .lean();

  if (!user || (requireAdmin && user.role !== 'admin')) {
    throw new AppError(INVALID_RESET_TOKEN_MESSAGE, 400);
  }

  if (
    !user.passwordResetExpiresAt ||
    new Date(user.passwordResetExpiresAt).getTime() <= now.getTime()
  ) {
    throw new AppError(EXPIRED_RESET_TOKEN_MESSAGE, 400);
  }

  const normalizedEmail = normalizeEmail(user.email);

  if (isCommonPassword(newPassword)) {
    throw new AppError('Please choose a stronger password.', 400, [
      { field: 'newPassword', message: 'This password is too common' },
    ]);
  }

  if (newPassword.trim().toLowerCase() === normalizedEmail) {
    throw new AppError('Please choose a stronger password.', 400, [
      { field: 'newPassword', message: 'Password cannot match your email address' },
    ]);
  }

  const newPasswordHash = await bcrypt.hash(newPassword, 10);

  // Atomically verify & consume the reset token so concurrent replays cannot reuse it
  const updatedUser = await User.findOneAndUpdate(
    {
      _id: user._id,
      passwordResetTokenHash: tokenHash,
      passwordResetExpiresAt: { $gt: new Date() },
      ...(requireAdmin ? { role: 'admin' } : {}),
    },
    {
      $set: {
        passwordHash: newPasswordHash,
        passwordChangedAt: new Date(),
        passwordResetTokenHash: null,
        passwordResetExpiresAt: null,
      },
      $inc: {
        tokenVersion: 1,
      },
    },
    { new: true }
  )
    .select('_id email role')
    .lean();

  if (!updatedUser) {
    throw new AppError(INVALID_RESET_TOKEN_MESSAGE, 400);
  }

  await clearFailedLoginAttempts(normalizedEmail, req.ip);
  disconnectUserSockets(updatedUser._id);

  // Best-effort confirmation email (never blocks reset success or leaks secrets)
  try {
    await sendPasswordChangedConfirmationEmail({
      to: updatedUser.email,
      isAdmin: updatedUser.role === 'admin',
    });
  } catch (err) {
    logSafeEmailError('password-reset confirmation email', err);
  }

  return sendSuccess(res, {}, 'Password updated successfully', 200);
}

const forgotPassword = asyncHandler(async (req, res) =>
  handleForgotPassword({
    req,
    res,
    requireAdmin: false,
    resetBaseUrl: env.clientUrl,
  })
);

const adminForgotPassword = asyncHandler(async (req, res) =>
  handleForgotPassword({
    req,
    res,
    requireAdmin: true,
    resetBaseUrl: env.adminUrl,
  })
);

const resetPassword = asyncHandler(async (req, res) =>
  handleResetPassword({
    req,
    res,
    requireAdmin: false,
  })
);

const adminResetPassword = asyncHandler(async (req, res) =>
  handleResetPassword({
    req,
    res,
    requireAdmin: true,
  })
);

module.exports = {
  registerSchema,
  loginSchema,
  changePasswordSchema,
  forgotPasswordSchema,
  resetPasswordSchema,
  register,
  login,
  getMe,
  adminLogin,
  getAdminMe,
  changePassword,
  adminChangePassword,
  forgotPassword,
  adminForgotPassword,
  resetPassword,
  adminResetPassword,
};
