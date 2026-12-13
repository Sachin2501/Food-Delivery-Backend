const Joi = require('joi');
const mongoose = require('mongoose');
const { AppError } = require('../utils/apiResponse');
const { escapeRegex } = require('../utils/orderPricing');

const MAX_SEARCH_LENGTH = 50;

function objectIdField(label = 'id') {
  return Joi.string()
    .trim()
    .custom((value, helpers) => {
      if (!mongoose.Types.ObjectId.isValid(value)) {
        return helpers.error('any.invalid');
      }
      return value;
    }, 'MongoDB ObjectId')
    .messages({ 'any.invalid': `Invalid ${label} format` });
}

function sanitizeSearchTerm(raw, maxLength = MAX_SEARCH_LENGTH) {
  if (raw === undefined || raw === null) return '';
  const trimmed = String(raw).trim();
  if (!trimmed) return '';
  return trimmed.slice(0, maxLength);
}

// Sanitize & length-limit search term for MongoDB $text queries (strips quotes/negation operators)
function sanitizeTextSearchTerm(raw, maxLength = MAX_SEARCH_LENGTH) {
  const term = sanitizeSearchTerm(raw, maxLength);
  if (!term) return '';
  return term
    .replace(/["\\$]/g, ' ')
    .replace(/(^|\s)-+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildPrefixRegex(raw, maxLength = MAX_SEARCH_LENGTH) {
  const term = sanitizeSearchTerm(raw, maxLength);
  if (!term) return null;
  return { $regex: `^${escapeRegex(term)}`, $options: 'i' };
}

function validate(schema, source = 'body') {
  return (req, _res, next) => {
    const { error, value } = schema.validate(req[source], {
      abortEarly: false,
      stripUnknown: true,
      convert: true,
    });

    if (error) {
      const errors = error.details.map((detail) => ({
        field: detail.path.join('.') || source,
        message: detail.message.replace(/"/g, ''),
      }));
      return next(new AppError('Validation failed', 400, errors));
    }

    req[source] = value;
    return next();
  };
}

function validateObjectId(paramName = 'id') {
  return (req, _res, next) => {
    const id = req.params[paramName];
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return next(
        new AppError(`Invalid ${paramName} format`, 400, [
          { field: paramName, message: `Invalid MongoDB ObjectId for ${paramName}` },
        ])
      );
    }
    return next();
  };
}

module.exports = {
  MAX_SEARCH_LENGTH,
  objectIdField,
  sanitizeSearchTerm,
  sanitizeTextSearchTerm,
  buildPrefixRegex,
  validate,
  validateObjectId,
};
