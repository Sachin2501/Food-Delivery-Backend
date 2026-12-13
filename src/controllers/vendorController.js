const Joi = require('joi');
const { Vendor } = require('../models/Vendor');
const { Product } = require('../models/Product');
const { Order } = require('../models/Order');
const {
  uploadBufferToCloudinary,
  deleteCloudinaryImage,
} = require('../config/cloudinary');
const {
  HARD_MAX_LIMIT,
  AppError,
  sendSuccess,
  parsePagination,
  buildPaginationMeta,
} = require('../utils/apiResponse');
const {
  buildPrefixRegex,
  sanitizeTextSearchTerm,
} = require('../middleware/validate');
const { emitCatalogChanged } = require('../realtime');
const asyncHandler = require('../utils/asyncHandler');

const ACTIVE_ORDER_STATUSES = ['Processing', 'Out for Delivery'];
const VENDOR_SELECT_FIELDS = '_id firmName area region offer image createdAt';

const createVendorSchema = Joi.object({
  firmName: Joi.string().trim().min(2).max(120).required(),
  area: Joi.string().trim().min(2).max(120).required(),
  region: Joi.array().items(Joi.string().trim().min(1).max(60)).default([]),
  offer: Joi.string().trim().allow('').max(120).default(''),
});

const updateVendorSchema = Joi.object({
  firmName: Joi.string().trim().min(2).max(120),
  area: Joi.string().trim().min(2).max(120),
  region: Joi.array().items(Joi.string().trim().min(1).max(60)),
  offer: Joi.string().trim().allow('').max(120),
}).min(0);

function safeDeleteCloudinary(imageUrl) {
  if (typeof deleteCloudinaryImage === 'function' && imageUrl) {
    return deleteCloudinaryImage(imageUrl).catch(() => false);
  }
  return Promise.resolve(false);
}

function parseRegionField(rawRegion, rawRegionBrackets) {
  const input = rawRegion !== undefined ? rawRegion : rawRegionBrackets;
  if (input === undefined || input === null || input === '') {
    return undefined;
  }

  if (Array.isArray(input)) {
    return input
      .flatMap((entry) => String(entry).split(','))
      .map((s) => s.trim())
      .filter(Boolean);
  }

  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          return parsed.map((s) => String(s).trim()).filter(Boolean);
        }
      } catch (_err) {
        // Fall back to comma-separated parsing
      }
    }
    return trimmed
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }

  return [];
}

function formatVendor(vendorDoc) {
  const vendor =
    typeof vendorDoc.toObject === 'function' ? vendorDoc.toObject() : vendorDoc;
  return {
    _id: String(vendor._id),
    firmName: vendor.firmName,
    area: vendor.area,
    region: Array.isArray(vendor.region) ? vendor.region : [],
    offer: vendor.offer || '',
    image: vendor.image,
    createdAt: vendor.createdAt ? new Date(vendor.createdAt).toISOString() : null,
  };
}

function validateVendorBody(schema, body) {
  const normalized = {
    firmName: body.firmName,
    area: body.area,
    offer: body.offer,
  };

  const parsedRegion = parseRegionField(body.region, body['region[]']);
  if (parsedRegion !== undefined) {
    normalized.region = parsedRegion;
  }

  // Remove undefined keys so partial updates on PUT work cleanly
  Object.keys(normalized).forEach((k) => {
    if (normalized[k] === undefined) delete normalized[k];
  });

  const { error, value } = schema.validate(normalized, {
    abortEarly: false,
    stripUnknown: true,
    convert: true,
  });

  if (error) {
    const errors = error.details.map((d) => ({
      field: d.path.join('.') || 'body',
      message: d.message.replace(/"/g, ''),
    }));
    throw new AppError('Validation failed', 400, errors);
  }

  return value;
}

// Shared vendor query helper for both public and admin list endpoints
async function listVendors(query) {
  const { order = 'desc', region, search, page: rawPage, limit: rawLimit } = query;

  const filter = {};
  const regionRegex = buildPrefixRegex(region);
  if (regionRegex) {
    filter.region = regionRegex;
  }

  const textSearchTerm = sanitizeTextSearchTerm(search);
  if (textSearchTerm) {
    filter.$text = { $search: textSearchTerm };
  }

  const sortDirection = String(order).toLowerCase() === 'asc' ? 1 : -1;
  const sort = { createdAt: sortDirection };
  const wantsPagination = rawPage !== undefined || rawLimit !== undefined;

  if (wantsPagination) {
    const { page, limit, skip } = parsePagination(query, 20, HARD_MAX_LIMIT);
    const [vendors, total] = await Promise.all([
      Vendor.find(filter)
        .select(VENDOR_SELECT_FIELDS)
        .sort(sort)
        .skip(skip)
        .limit(limit)
        .lean(),
      Vendor.countDocuments(filter),
    ]);

    return {
      vendors: vendors.map(formatVendor),
      ...buildPaginationMeta(total, page, limit),
    };
  }

  // When page/limit are omitted, return full list capped at HARD_MAX_LIMIT (50)
  const vendors = await Vendor.find(filter)
    .select(VENDOR_SELECT_FIELDS)
    .sort(sort)
    .limit(HARD_MAX_LIMIT)
    .lean();

  return { vendors: vendors.map(formatVendor) };
}

const getPublicVendors = asyncHandler(async (req, res) => {
  const data = await listVendors(req.query);
  return sendSuccess(res, data, 'OK', 200);
});

const getVendorById = asyncHandler(async (req, res) => {
  const vendor = await Vendor.findById(req.params.id)
    .select(VENDOR_SELECT_FIELDS)
    .lean();
  if (!vendor) {
    throw new AppError('Restaurant not found', 404);
  }

  return sendSuccess(res, { vendor: formatVendor(vendor) }, 'OK', 200);
});

const getAdminVendors = asyncHandler(async (req, res) => {
  const data = await listVendors(req.query);
  return sendSuccess(res, data, 'OK', 200);
});

const createVendor = asyncHandler(async (req, res) => {
  const data = validateVendorBody(createVendorSchema, req.body);

  if (!req.file) {
    throw new AppError('Restaurant image is required', 400, [
      { field: 'image', message: 'Please upload a JPG, PNG, or WEBP image (max 2 MB)' },
    ]);
  }

  const imageUrl = await uploadBufferToCloudinary(
    req.file.buffer,
    'food-delivery/vendors'
  );

  const vendor = await Vendor.create({
    firmName: data.firmName,
    area: data.area,
    region: data.region,
    offer: data.offer,
    image: imageUrl,
  });

  emitCatalogChanged({
    entity: 'vendor',
    action: 'created',
    id: vendor._id,
  });

  return sendSuccess(
    res,
    { vendor: formatVendor(vendor) },
    'Restaurant created successfully',
    201
  );
});

const updateVendor = asyncHandler(async (req, res) => {
  const vendor = await Vendor.findById(req.params.id);
  if (!vendor) {
    throw new AppError('Restaurant not found', 404);
  }

  const data = validateVendorBody(updateVendorSchema, req.body);
  const previousImage = vendor.image;

  if (req.file) {
    data.image = await uploadBufferToCloudinary(
      req.file.buffer,
      'food-delivery/vendors'
    );
  }

  Object.assign(vendor, data);
  await vendor.save();

  if (req.file && previousImage && previousImage !== vendor.image) {
    await safeDeleteCloudinary(previousImage);
  }

  emitCatalogChanged({
    entity: 'vendor',
    action: 'updated',
    id: vendor._id,
  });

  return sendSuccess(
    res,
    { vendor: formatVendor(vendor) },
    'Restaurant updated successfully',
    200
  );
});

const deleteVendor = asyncHandler(async (req, res) => {
  const vendor = await Vendor.findById(req.params.id);
  if (!vendor) {
    throw new AppError('Restaurant not found', 404);
  }

  const hasActiveOrders = await Order.exists({
    restaurant: vendor._id,
    status: { $in: ACTIVE_ORDER_STATUSES },
  });

  if (hasActiveOrders) {
    throw new AppError(
      'Cannot delete this restaurant while it has active orders (Processing or Out for Delivery).',
      409
    );
  }

  // Collect IDs and images before deleting documents so Cloudinary assets and realtime events can be emitted
  const productDocs = await Product.find({ vendorId: vendor._id })
    .select('_id image')
    .lean();
  const imagesToDelete = [
    vendor.image,
    ...productDocs.map((p) => p.image),
  ].filter(Boolean);

  await Product.deleteMany({ vendorId: vendor._id });
  await vendor.deleteOne();

  // Best-effort Cloudinary cleanup (never fails the response)
  await Promise.all(imagesToDelete.map((imgUrl) => safeDeleteCloudinary(imgUrl)));

  emitCatalogChanged({
    entity: 'vendor',
    action: 'deleted',
    id: vendor._id,
  });
  for (const removedProduct of productDocs) {
    emitCatalogChanged({
      entity: 'product',
      action: 'deleted',
      id: removedProduct._id,
      vendorId: vendor._id,
    });
  }

  return sendSuccess(
    res,
    { deletedId: String(vendor._id) },
    'Restaurant and its products deleted successfully',
    200
  );
});

module.exports = {
  getPublicVendors,
  getVendorById,
  getAdminVendors,
  createVendor,
  updateVendor,
  deleteVendor,
};
