const { env } = require('../config/env');
const { sendError } = require('../utils/apiResponse');

function notFoundHandler(req, res) {
  return sendError(res, `Route not found: ${req.method} ${req.originalUrl}`, 404, []);
}

function errorHandler(err, _req, res, _next) {
  if (err.isOperational) {
    return sendError(res, err.message, err.statusCode, err.errors);
  }

  // Mongoose invalid ObjectId / CastError
  if (err.name === 'CastError') {
    return sendError(res, `Invalid value for ${err.path}`, 400, [
      { field: err.path || 'id', message: `Invalid ${err.path || 'id'}` },
    ]);
  }

  // Mongoose schema validation error
  if (err.name === 'ValidationError') {
    const errors = Object.values(err.errors || {}).map((e) => ({
      field: e.path,
      message: e.message,
    }));
    return sendError(res, 'Validation failed', 400, errors);
  }

  // MongoDB duplicate key error (E11000)
  if (err.code === 11000) {
    const field = Object.keys(err.keyPattern || err.keyValue || {})[0] || 'field';
    return sendError(res, `Duplicate value for ${field}`, 409, [
      { field, message: `${field} already exists` },
    ]);
  }

  // Malformed JSON body
  if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
    return sendError(res, 'Malformed JSON payload', 400, [
      { field: 'body', message: 'Request body must be valid JSON' },
    ]);
  }

  // Payload too large (100kb JSON limit)
  if (err.type === 'entity.too.large' || err.status === 413) {
    return sendError(res, 'Request payload is too large', 413, []);
  }

  // CORS origin blocked
  if (err.message && err.message.startsWith('CORS blocked')) {
    return sendError(res, err.message, 403, []);
  }

  // Never log request bodies; avoid dumping full stack objects in production
  if (env.nodeEnv !== 'test') {
    if (env.nodeEnv === 'production') {
      console.error('[ERROR]', err.name || 'Error', err.message || 'Unhandled error');
    } else {
      console.error('[ERROR]', err.stack || err.message);
    }
  }

  return sendError(
    res,
    env.nodeEnv === 'production'
      ? 'Internal server error'
      : err.message || 'Internal server error',
    err.statusCode || 500,
    []
  );
}

module.exports = {
  notFoundHandler,
  errorHandler,
};
