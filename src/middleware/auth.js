const jwt = require('jsonwebtoken');
const { env } = require('../config/env');
const { User } = require('../models/User');
const { AppError } = require('../utils/apiResponse');
const asyncHandler = require('../utils/asyncHandler');

const protect = asyncHandler(async (req, _res, next) => {
  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    throw new AppError('Authentication required. Please log in.', 401);
  }

  const token = authHeader.split(' ')[1];
  if (!token) {
    throw new AppError('Authentication token is missing.', 401);
  }

  let decoded;
  try {
    decoded = jwt.verify(token, env.jwtSecret, { algorithms: ['HS256'] });
  } catch (err) {
    if (err.name === 'TokenExpiredError') {
      throw new AppError('Session expired. Please log in again.', 401);
    }
    throw new AppError('Invalid authentication token.', 401);
  }

  // Always re-read user, role, tokenVersion & passwordChangedAt from DB using a minimal lean projection
  const user = await User.findById(decoded.id)
    .select('_id username email role +tokenVersion +passwordChangedAt')
    .lean();
  if (!user) {
    throw new AppError('User account no longer exists.', 401);
  }

  const currentVersion = Number.isInteger(user.tokenVersion) ? user.tokenVersion : 0;
  const tokenVersion = Number.isInteger(decoded.tv) ? decoded.tv : 0;
  if (tokenVersion !== currentVersion) {
    throw new AppError('Session expired. Please log in again.', 401);
  }

  if (user.passwordChangedAt && typeof decoded.iat === 'number') {
    const changedAtSec = Math.floor(new Date(user.passwordChangedAt).getTime() / 1000);
    if (decoded.iat < changedAtSec) {
      throw new AppError('Session expired. Please log in again.', 401);
    }
  }

  req.user = user;
  req.authTokenPayload = decoded;
  next();
});

function adminOnly(req, _res, next) {
  if (!req.user) {
    return next(new AppError('Authentication required. Please log in.', 401));
  }

  if (req.user.role !== 'admin') {
    return next(new AppError('Access denied. Admin privileges required.', 403));
  }

  return next();
}

// Generic 401 check requiring both JWT role and live DB role to be "admin" (no 403 leak)
function adminTokenOnly(req, _res, next) {
  if (
    !req.user ||
    req.user.role !== 'admin' ||
    !req.authTokenPayload ||
    req.authTokenPayload.role !== 'admin'
  ) {
    return next(new AppError('Invalid email or password', 401));
  }

  return next();
}

module.exports = {
  protect,
  adminOnly,
  adminTokenOnly,
};
