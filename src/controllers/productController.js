const Joi = require('joi');
const mongoose = require('mongoose');
const { Product, PRODUCT_CATEGORIES } = require('../models/Product');
const { Vendor } = require('../models/Vendor');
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
  objectIdField,
  sanitizeTextSearchTerm,
} = require('../middleware/validate');
const { emitCatalogChanged } = require('../realtime');
const asyncHandler = require('../utils/asyncHandler');

const ACTIVE_ORDER_STATUSES = ['Processing', 'Out for Delivery'];
const PUBLIC_PRODUCT_FIELDS =
  '_id productName price description image category isAvailable';
const ADMIN_PRODUCT_FIELDS =
  '_id productName price description category vendorId isAvailable image createdAt updatedAt';

const createProductSchema = Joi.object({
  productName: Joi.string().trim().min(2).max(140).required(),
  price: Joi.number().min(0).required(),
  description: Joi.string().trim().allow('').max(500).default(''),
  category: Joi.string()
    .valid(...PRODUCT_CATEGORIES)
    .required(),
  vendorId: objectIdField('vendorId').required(),
  isAvailable: Joi.boolean().default(true),
});

const updateProductSchema = Joi.object({
  productName: Joi.string().trim().min(2).max(140),
  price: Joi.number().min(0),
  description: Joi.string().trim().allow('').max(500),
  category: Joi.string().valid(...PRODUCT_CATEGORIES),
  vendorId: objectIdField('vendorId'),
  isAvailable: Joi.boolean(),
}).min(0);

const availabilitySchema = Joi.object({
  isAvailable: Joi.boolean().strict().required(),
});

function safeDeleteCloudinary(imageUrl) {
  if (typeof deleteCloudinaryImage === 'function' && imageUrl) {
    return deleteCloudinaryImage(imageUrl).catch(() => false);
  }
  return Promise.resolve(false);
}

function formatPublicProduct(productDoc) {
  const product =
    typeof productDoc.toObject === 'function' ? productDoc.toObject() : productDoc;
  return {
    _id: String(product._id),
    productName: product.productName,
    price: product.price,
    description: product.description || '',
    image: product.image,
    category: product.category,
    isAvailable: Boolean(product.isAvailable),
  };
}

function formatAdminProduct(productDoc, vendorOverride = null) {
  const product =
    typeof productDoc.toObject === 'function' ? productDoc.toObject() : productDoc;

  const vendorSource = vendorOverride || product.vendorId;
  const populatedVendor =
    vendorSource && typeof vendorSource === 'object' && vendorSource._id
      ? {
          _id: String(vendorSource._id),
          firmName: vendorSource.firmName,
        }
      : null;

  return {
    _id: String(product._id),
    productName: product.productName,
    price: product.price,
    description: product.description || '',
    category: product.category,
    vendorId: populatedVendor ? populatedVendor._id : String(product.vendorId),
    firmName: populatedVendor ? populatedVendor.firmName : '',
    vendor: populatedVendor,
    isAvailable: Boolean(product.isAvailable),
    image: product.image,
    createdAt: product.createdAt ? new Date(product.createdAt).toISOString() : null,
    updatedAt: product.updatedAt ? new Date(product.updatedAt).toISOString() : null,
  };
}

function validateProductMultipart(schema, body) {
  const payload = {};
  const allowedKeys = [
    'productName',
    'price',
    'description',
    'category',
    'vendorId',
    'isAvailable',
  ];

  for (const key of allowedKeys) {
    if (body[key] !== undefined) {
      payload[key] = body[key];
    }
  }

  const { error, value } = schema.validate(payload, {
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

const getProductsByFirm = asyncHandler(async (req, res) => {
  const { firmId } = req.params;
  const { search, category, page: rawPage, limit: rawLimit } = req.query;

  const vendorExists = await Vendor.exists({ _id: firmId });
  if (!vendorExists) {
    throw new AppError('Restaurant not found', 404);
  }

  const filter = { vendorId: firmId };

  if (category && String(category).trim()) {
    const cat = String(category).trim();
    if (!PRODUCT_CATEGORIES.includes(cat)) {
      throw new AppError('Invalid product category', 400, [
        {
          field: 'category',
          message: `Category must be one of: ${PRODUCT_CATEGORIES.join(', ')}`,
        },
      ]);
    }
    filter.category = cat;
  }

  const textSearchTerm = sanitizeTextSearchTerm(search);
  if (textSearchTerm) {
    filter.$text = { $search: textSearchTerm };
  }

  const wantsPagination = rawPage !== undefined || rawLimit !== undefined;

  if (wantsPagination) {
    const { page, limit, skip } = parsePagination(
      req.query,
      HARD_MAX_LIMIT,
      HARD_MAX_LIMIT
    );
    const [products, total] = await Promise.all([
      Product.find(filter)
        .select(PUBLIC_PRODUCT_FIELDS)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      Product.countDocuments(filter),
    ]);

    return sendSuccess(
      res,
      {
        products: products.map(formatPublicProduct),
        ...buildPaginationMeta(total, page, limit),
      },
      'OK',
      200
    );
  }

  // Public menu default limit 50, max 50 (no unbounded query)
  const products = await Product.find(filter)
    .select(PUBLIC_PRODUCT_FIELDS)
    .sort({ createdAt: -1 })
    .limit(HARD_MAX_LIMIT)
    .lean();

  return sendSuccess(
    res,
    { products: products.map(formatPublicProduct) },
    'OK',
    200
  );
});

const getAdminProducts = asyncHandler(async (req, res) => {
  const { search, vendorId, category } = req.query;
  const { page, limit, skip } = parsePagination(req.query, 20, HARD_MAX_LIMIT);

  const filter = {};

  if (vendorId && String(vendorId).trim()) {
    const trimmedVendorId = String(vendorId).trim();
    if (!mongoose.Types.ObjectId.isValid(trimmedVendorId)) {
      throw new AppError('Invalid vendorId query parameter', 400, [
        { field: 'vendorId', message: 'Invalid MongoDB ObjectId' },
      ]);
    }
    filter.vendorId = trimmedVendorId;
  }

  if (category && String(category).trim()) {
    const cat = String(category).trim();
    if (!PRODUCT_CATEGORIES.includes(cat)) {
      throw new AppError('Invalid category query parameter', 400, [
        {
          field: 'category',
          message: `Category must be one of: ${PRODUCT_CATEGORIES.join(', ')}`,
        },
      ]);
    }
    filter.category = cat;
  }

  const textSearchTerm = sanitizeTextSearchTerm(search);
  if (textSearchTerm) {
    filter.$text = { $search: textSearchTerm };
  }

  const [products, total] = await Promise.all([
    Product.find(filter)
      .select(ADMIN_PRODUCT_FIELDS)
      .populate('vendorId', 'firmName')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    Product.countDocuments(filter),
  ]);

  return sendSuccess(
    res,
    {
      items: products.map((p) => formatAdminProduct(p)),
      ...buildPaginationMeta(total, page, limit),
    },
    'OK',
    200
  );
});

const createProduct = asyncHandler(async (req, res) => {
  const data = validateProductMultipart(createProductSchema, req.body);

  const vendor = await Vendor.findById(data.vendorId)
    .select('_id firmName')
    .lean();
  if (!vendor) {
    throw new AppError('Selected restaurant (vendorId) not found', 404, [
      { field: 'vendorId', message: 'Restaurant does not exist' },
    ]);
  }

  if (!req.file) {
    throw new AppError('Product image is required', 400, [
      { field: 'image', message: 'Please upload a JPG, PNG, or WEBP image (max 2 MB)' },
    ]);
  }

  const imageUrl = await uploadBufferToCloudinary(
    req.file.buffer,
    'food-delivery/products'
  );

  const product = await Product.create({
    productName: data.productName,
    price: data.price,
    description: data.description,
    category: data.category,
    vendorId: data.vendorId,
    isAvailable: data.isAvailable,
    image: imageUrl,
  });

  emitCatalogChanged({
    entity: 'product',
    action: 'created',
    id: product._id,
    vendorId: product.vendorId,
  });

  // Reuse already-fetched vendor instead of running a redundant populate query
  return sendSuccess(
    res,
    { product: formatAdminProduct(product, vendor) },
    'Product created successfully',
    201
  );
});

const updateProduct = asyncHandler(async (req, res) => {
  const product = await Product.findById(req.params.id);
  if (!product) {
    throw new AppError('Product not found', 404);
  }

  const data = validateProductMultipart(updateProductSchema, req.body);
  let vendorDoc = null;

  if (data.vendorId) {
    vendorDoc = await Vendor.findById(data.vendorId)
      .select('_id firmName')
      .lean();
    if (!vendorDoc) {
      throw new AppError('Selected restaurant (vendorId) not found', 404, [
        { field: 'vendorId', message: 'Restaurant does not exist' },
      ]);
    }
  }

  const previousImage = product.image;

  if (req.file) {
    data.image = await uploadBufferToCloudinary(
      req.file.buffer,
      'food-delivery/products'
    );
  }

  Object.assign(product, data);
  await product.save();

  if (req.file && previousImage && previousImage !== product.image) {
    await safeDeleteCloudinary(previousImage);
  }

  if (!vendorDoc) {
    vendorDoc = await Vendor.findById(product.vendorId)
      .select('_id firmName')
      .lean();
  }

  emitCatalogChanged({
    entity: 'product',
    action: 'updated',
    id: product._id,
    vendorId: product.vendorId,
  });

  return sendSuccess(
    res,
    { product: formatAdminProduct(product, vendorDoc) },
    'Product updated successfully',
    200
  );
});

const toggleProductAvailability = asyncHandler(async (req, res) => {
  const product = await Product.findByIdAndUpdate(
    req.params.id,
    { $set: { isAvailable: req.body.isAvailable } },
    { new: true }
  )
    .select(ADMIN_PRODUCT_FIELDS)
    .populate('vendorId', 'firmName')
    .lean();

  if (!product) {
    throw new AppError('Product not found', 404);
  }

  emitCatalogChanged({
    entity: 'product',
    action: 'updated',
    id: product._id,
    vendorId:
      product.vendorId && product.vendorId._id
        ? product.vendorId._id
        : product.vendorId,
  });

  return sendSuccess(
    res,
    { product: formatAdminProduct(product) },
    'Product availability updated',
    200
  );
});

const deleteProduct = asyncHandler(async (req, res) => {
  const product = await Product.findById(req.params.id)
    .select('_id vendorId image')
    .lean();
  if (!product) {
    throw new AppError('Product not found', 404);
  }

  const inActiveOrder = await Order.exists({
    'items.productId': product._id,
    status: { $in: ACTIVE_ORDER_STATUSES },
  });

  if (inActiveOrder) {
    throw new AppError(
      'Cannot delete this item because it is part of an active order (Processing or Out for Delivery). Please mark it unavailable instead.',
      409
    );
  }

  await Product.deleteOne({ _id: product._id });
  await safeDeleteCloudinary(product.image);

  emitCatalogChanged({
    entity: 'product',
    action: 'deleted',
    id: product._id,
    vendorId: product.vendorId,
  });

  return sendSuccess(
    res,
    { deletedId: String(product._id) },
    'Product deleted successfully',
    200
  );
});

module.exports = {
  availabilitySchema,
  getProductsByFirm,
  getAdminProducts,
  createProduct,
  updateProduct,
  toggleProductAvailability,
  deleteProduct,
};
