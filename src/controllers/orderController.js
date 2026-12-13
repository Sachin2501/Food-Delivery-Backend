const Joi = require('joi');
const mongoose = require('mongoose');
const {
  Order,
  ORDER_STATUSES,
  PAYMENT_METHODS,
  PAYMENT_STATUSES,
} = require('../models/Order');
const { Product } = require('../models/Product');
const { Vendor } = require('../models/Vendor');
const { User } = require('../models/User');
const { getRazorpayInstance } = require('../config/razorpay');
const {
  HARD_MAX_LIMIT,
  AppError,
  sendSuccess,
  parsePagination,
  buildPaginationMeta,
  formatOrder,
} = require('../utils/apiResponse');
const { calculateOrderPricing } = require('../utils/orderPricing');
const { invalidateStatsCache } = require('../utils/statsCache');
const {
  objectIdField,
  sanitizeSearchTerm,
  buildPrefixRegex,
} = require('../middleware/validate');
const {
  emitOrderNew,
  emitOrderUpdated,
  emitStatsChanged,
} = require('../realtime');
const asyncHandler = require('../utils/asyncHandler');

const ALLOWED_STATUS_TRANSITIONS = {
  Processing: ['Out for Delivery', 'Cancelled'],
  'Out for Delivery': ['Delivered', 'Cancelled'],
  Delivered: [],
  Cancelled: [],
};

// Reverse map for atomic findOneAndUpdate status transition guards
const REQUIRED_CURRENT_STATUS_FOR_NEXT = {
  'Out for Delivery': ['Processing'],
  Delivered: ['Out for Delivery'],
  Cancelled: ['Processing', 'Out for Delivery'],
  Processing: [],
};

const ORDER_LIST_SELECT =
  '_id user restaurant items address subtotal deliveryFee gst totalAmount status paymentMethod paymentStatus razorpayOrderId razorpayPaymentId paidAt refundReason createdAt updatedAt';

const createOrderSchema = Joi.object({
  restaurantId: objectIdField('restaurantId').required(),
  items: Joi.array()
    .items(
      Joi.object({
        productId: objectIdField('productId').required(),
        quantity: Joi.number().integer().min(1).max(50).required(),
      })
    )
    .min(1)
    .max(50)
    .required(),
  address: Joi.object({
    name: Joi.string().trim().min(2).max(100).required(),
    phone: Joi.string()
      .trim()
      .pattern(/^[0-9+\-\s]{7,15}$/)
      .required()
      .messages({
        'string.pattern.base': 'Phone number must be 7 to 15 digits',
      }),
    line1: Joi.string().trim().min(3).max(250).required(),
    city: Joi.string().trim().min(2).max(80).required(),
    pincode: Joi.string()
      .trim()
      .pattern(/^[0-9]{4,10}$/)
      .required()
      .messages({
        'string.pattern.base': 'Pincode must be 4 to 10 digits',
      }),
  }).required(),
  paymentMethod: Joi.string()
    .valid(...PAYMENT_METHODS)
    .required(),
});

const switchPaymentMethodSchema = Joi.object({
  paymentMethod: Joi.string().valid('COD').required(),
});

const updateStatusSchema = Joi.object({
  status: Joi.string()
    .valid(...ORDER_STATUSES)
    .required(),
});

const refundOrderSchema = Joi.object({
  reason: Joi.string().trim().min(3).max(500).required().messages({
    'any.required': 'Refund reason is required',
    'string.empty': 'Refund reason is required',
    'string.min': 'Refund reason must be at least 3 characters',
  }),
});

function parseDateBoundary(dateStr, isEnd = false) {
  if (!dateStr || !String(dateStr).trim()) return null;
  const trimmed = String(dateStr).trim();
  const isDateOnly = /^\d{4}-\d{2}-\d{2}$/.test(trimmed);
  const parsed = new Date(
    isDateOnly
      ? `${trimmed}T${isEnd ? '23:59:59.999' : '00:00:00.000'}Z`
      : trimmed
  );
  if (Number.isNaN(parsed.getTime())) {
    throw new AppError(`Invalid date value: ${trimmed}`, 400, [
      { field: isEnd ? 'to' : 'from', message: 'Must be a valid ISO date string' },
    ]);
  }
  return parsed;
}

const createOrder = asyncHandler(async (req, res) => {
  const { restaurantId, items, address, paymentMethod } = req.body;

  // 1. Verify restaurant exists (lean projection — reused in response)
  const restaurant = await Vendor.findById(restaurantId)
    .select('_id firmName')
    .lean();
  if (!restaurant) {
    throw new AppError('Restaurant not found', 404, [
      { field: 'restaurantId', message: 'Selected restaurant does not exist' },
    ]);
  }

  // 2. Merge quantities if duplicate productIds were sent
  const mergedQtyById = new Map();
  for (const item of items) {
    const key = String(item.productId);
    mergedQtyById.set(key, (mergedQtyById.get(key) || 0) + item.quantity);
  }
  const uniqueProductIds = Array.from(mergedQtyById.keys());

  // 3. Fetch authoritative products from MongoDB (never trust client prices)
  const dbProducts = await Product.find({ _id: { $in: uniqueProductIds } })
    .select('_id productName price vendorId isAvailable')
    .lean();
  const productMap = new Map(dbProducts.map((p) => [String(p._id), p]));

  const orderItems = [];
  for (const productId of uniqueProductIds) {
    const product = productMap.get(productId);
    if (!product) {
      throw new AppError(`Product not found: ${productId}`, 400, [
        { field: 'items', message: `Product ${productId} does not exist` },
      ]);
    }

    if (String(product.vendorId) !== String(restaurant._id)) {
      throw new AppError(
        `Product "${product.productName}" does not belong to the selected restaurant.`,
        400,
        [
          {
            field: 'items',
            message: `Product "${product.productName}" does not belong to restaurant ${restaurant.firmName}`,
          },
        ]
      );
    }

    if (!product.isAvailable) {
      throw new AppError(
        `Product "${product.productName}" is currently unavailable.`,
        400,
        [
          {
            field: 'items',
            message: `Product "${product.productName}" is unavailable`,
          },
        ]
      );
    }

    orderItems.push({
      productId: product._id,
      productName: product.productName,
      price: product.price,
      quantity: mergedQtyById.get(productId),
    });
  }

  // 4. Calculate totals on the server from DB prices
  const { subtotal, deliveryFee, gst, totalAmount, amountInPaise } =
    calculateOrderPricing(orderItems);

  // 5. Create Razorpay order if paymentMethod is RAZORPAY
  let razorpayOrder = null;
  let razorpayOrderId = null;

  if (paymentMethod === 'RAZORPAY') {
    const razorpay = getRazorpayInstance();
    const receipt = `rcpt_${Date.now()}_${String(req.user._id).slice(-6)}`;

    const rzpResponse = await razorpay.orders.create({
      amount: amountInPaise,
      currency: 'INR',
      receipt,
      notes: {
        userId: String(req.user._id),
        restaurantId: String(restaurant._id),
      },
    });

    razorpayOrderId = rzpResponse.id;
    razorpayOrder = {
      id: rzpResponse.id,
      amount: rzpResponse.amount,
      currency: rzpResponse.currency || 'INR',
    };
  }

  // 6. Save order (with duplicate-key race guard for concurrent Idempotency-Key calls)
  let order;
  try {
    order = await Order.create({
      user: req.user._id,
      restaurant: restaurant._id,
      items: orderItems,
      address,
      subtotal,
      deliveryFee,
      gst,
      totalAmount,
      status: 'Processing',
      paymentMethod,
      paymentStatus: 'Pending',
      razorpayOrderId,
      idempotencyKey: req.idempotencyKey || undefined,
    });
  } catch (err) {
    if (err.code === 11000 && req.idempotencyKey) {
      const existing = await Order.findOne({
        user: req.user._id,
        idempotencyKey: req.idempotencyKey,
      })
        .select(ORDER_LIST_SELECT)
        .populate('restaurant', 'firmName')
        .lean();

      if (existing) {
        const existingData = {
          order: formatOrder(existing, { user: req.user }),
        };
        if (existing.paymentMethod === 'RAZORPAY' && existing.razorpayOrderId) {
          existingData.razorpayOrder = {
            id: existing.razorpayOrderId,
            amount: Math.round(existing.totalAmount * 100),
            currency: 'INR',
          };
        }
        return sendSuccess(
          res,
          existingData,
          'Order already exists for this Idempotency-Key',
          200
        );
      }
    }
    throw err;
  }

  invalidateStatsCache();
  emitOrderNew(order._id);
  emitStatsChanged();

  // Reuse req.user & restaurant already in memory instead of 2 extra populate queries
  const responseData = {
    order: formatOrder(order, { user: req.user, restaurant }),
  };

  if (razorpayOrder) {
    responseData.razorpayOrder = razorpayOrder;
  }

  return sendSuccess(
    res,
    responseData,
    paymentMethod === 'COD'
      ? 'Order placed successfully with Cash on Delivery'
      : 'Order created. Complete Razorpay payment to confirm.',
    201
  );
});

const getMyOrders = asyncHandler(async (req, res) => {
  const { page, limit, skip } = parsePagination(req.query, 20, HARD_MAX_LIMIT);
  const filter = { user: req.user._id };

  const [orders, total] = await Promise.all([
    Order.find(filter)
      .select(ORDER_LIST_SELECT)
      .populate('restaurant', 'firmName')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    Order.countDocuments(filter),
  ]);

  return sendSuccess(
    res,
    {
      items: orders.map((order) => formatOrder(order, { user: req.user })),
      ...buildPaginationMeta(total, page, limit),
    },
    'OK',
    200
  );
});

const getMyOrderById = asyncHandler(async (req, res) => {
  const order = await Order.findById(req.params.id)
    .select(ORDER_LIST_SELECT)
    .populate('restaurant', 'firmName')
    .lean();

  if (!order) {
    throw new AppError('Order not found', 404);
  }

  if (String(order.user) !== String(req.user._id)) {
    throw new AppError('You are not authorized to access this order', 403);
  }

  return sendSuccess(
    res,
    { order: formatOrder(order, { user: req.user }) },
    'OK',
    200
  );
});

const cancelMyOrder = asyncHandler(async (req, res) => {
  // Atomic conditional update so concurrent cancel requests cannot both succeed
  const updated = await Order.findOneAndUpdate(
    {
      _id: req.params.id,
      user: req.user._id,
      status: 'Processing',
    },
    { $set: { status: 'Cancelled' } },
    { new: true }
  )
    .select(ORDER_LIST_SELECT)
    .populate('restaurant', 'firmName')
    .lean();

  if (!updated) {
    const existing = await Order.findById(req.params.id)
      .select('user status')
      .lean();
    if (!existing) {
      throw new AppError('Order not found', 404);
    }
    if (String(existing.user) !== String(req.user._id)) {
      throw new AppError('You are not authorized to cancel this order', 403);
    }
    throw new AppError(
      `Order cannot be cancelled once it is "${existing.status}". Only Processing orders can be cancelled.`,
      400
    );
  }

  invalidateStatsCache();
  emitOrderUpdated({
    orderId: updated._id,
    userId: updated.user,
    status: updated.status,
    paymentStatus: updated.paymentStatus,
  });
  emitStatsChanged();

  return sendSuccess(
    res,
    { order: formatOrder(updated, { user: req.user }) },
    'Order cancelled successfully',
    200
  );
});

const switchOrderPaymentMethod = asyncHandler(async (req, res) => {
  const updated = await Order.findOneAndUpdate(
    {
      _id: req.params.id,
      user: req.user._id,
      status: 'Processing',
      paymentStatus: { $in: ['Pending', 'Failed'] },
    },
    {
      $set: {
        paymentMethod: 'COD',
        paymentStatus: 'Pending',
      },
    },
    { new: true }
  )
    .select(ORDER_LIST_SELECT)
    .populate('restaurant', 'firmName')
    .lean();

  if (!updated) {
    const existing = await Order.findById(req.params.id)
      .select('user status paymentStatus')
      .lean();
    if (!existing) {
      throw new AppError('Order not found', 404);
    }
    if (String(existing.user) !== String(req.user._id)) {
      throw new AppError('You are not authorized to update this order', 403);
    }
    if (existing.status !== 'Processing') {
      throw new AppError(
        'Payment method can only be switched while order status is Processing.',
        400
      );
    }
    throw new AppError(
      `Cannot switch payment method when payment status is "${existing.paymentStatus}".`,
      400
    );
  }

  invalidateStatsCache();
  emitOrderUpdated({
    orderId: updated._id,
    userId: updated.user,
    status: updated.status,
    paymentStatus: updated.paymentStatus,
  });
  emitStatsChanged();

  return sendSuccess(
    res,
    { order: formatOrder(updated, { user: req.user }) },
    'Order payment method switched to COD',
    200
  );
});

const getAdminOrders = asyncHandler(async (req, res) => {
  const { status, paymentStatus, paymentMethod, from, to, search } = req.query;
  const { page, limit, skip } = parsePagination(req.query, 20, HARD_MAX_LIMIT);

  const filter = {};

  if (status && String(status).trim()) {
    const val = String(status).trim();
    if (!ORDER_STATUSES.includes(val)) {
      throw new AppError('Invalid status filter', 400, [
        { field: 'status', message: `Must be one of: ${ORDER_STATUSES.join(', ')}` },
      ]);
    }
    filter.status = val;
  }

  if (paymentStatus && String(paymentStatus).trim()) {
    const val = String(paymentStatus).trim();
    if (!PAYMENT_STATUSES.includes(val)) {
      throw new AppError('Invalid paymentStatus filter', 400, [
        {
          field: 'paymentStatus',
          message: `Must be one of: ${PAYMENT_STATUSES.join(', ')}`,
        },
      ]);
    }
    filter.paymentStatus = val;
  }

  if (paymentMethod && String(paymentMethod).trim()) {
    const val = String(paymentMethod).trim();
    if (!PAYMENT_METHODS.includes(val)) {
      throw new AppError('Invalid paymentMethod filter', 400, [
        {
          field: 'paymentMethod',
          message: `Must be one of: ${PAYMENT_METHODS.join(', ')}`,
        },
      ]);
    }
    filter.paymentMethod = val;
  }

  const fromDate = parseDateBoundary(from, false);
  const toDate = parseDateBoundary(to, true);
  if (fromDate || toDate) {
    filter.createdAt = {};
    if (fromDate) filter.createdAt.$gte = fromDate;
    if (toDate) filter.createdAt.$lte = toDate;
  }

  const term = sanitizeSearchTerm(search);
  if (term) {
    const prefixRegex = buildPrefixRegex(term);
    const orClauses = [
      { 'address.name': prefixRegex },
      { 'address.phone': prefixRegex },
    ];

    if (mongoose.Types.ObjectId.isValid(term)) {
      orClauses.push({ _id: new mongoose.Types.ObjectId(term) });
    }

    // Bounded lean user lookup (max 50 IDs) so broad searches never overload memory
    const matchingUsers = await User.find({
      $or: [{ username: prefixRegex }, { email: prefixRegex }],
    })
      .select('_id')
      .limit(HARD_MAX_LIMIT)
      .lean();

    if (matchingUsers.length > 0) {
      orClauses.push({ user: { $in: matchingUsers.map((u) => u._id) } });
    }

    filter.$or = orClauses;
  }

  const [orders, total] = await Promise.all([
    Order.find(filter)
      .select(ORDER_LIST_SELECT)
      .populate('user', 'username email')
      .populate('restaurant', 'firmName')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    Order.countDocuments(filter),
  ]);

  return sendSuccess(
    res,
    {
      items: orders.map((order) => formatOrder(order)),
      ...buildPaginationMeta(total, page, limit),
    },
    'OK',
    200
  );
});

const getAdminOrderById = asyncHandler(async (req, res) => {
  const order = await Order.findById(req.params.id)
    .select(ORDER_LIST_SELECT)
    .populate('user', 'username email')
    .populate('restaurant', 'firmName')
    .lean();

  if (!order) {
    throw new AppError('Order not found', 404);
  }

  return sendSuccess(res, { order: formatOrder(order) }, 'OK', 200);
});

const updateAdminOrderStatus = asyncHandler(async (req, res) => {
  const { status: nextStatus } = req.body;
  const allowedCurrentStatuses = REQUIRED_CURRENT_STATUS_FOR_NEXT[nextStatus] || [];

  let updated = null;
  if (allowedCurrentStatuses.length > 0) {
    // Atomic conditional transition so concurrent requests cannot race
    updated = await Order.findOneAndUpdate(
      {
        _id: req.params.id,
        status: { $in: allowedCurrentStatuses },
      },
      { $set: { status: nextStatus } },
      { new: true }
    )
      .select(ORDER_LIST_SELECT)
      .populate('user', 'username email')
      .populate('restaurant', 'firmName')
      .lean();
  }

  if (!updated) {
    const existing = await Order.findById(req.params.id).select('status').lean();
    if (!existing) {
      throw new AppError('Order not found', 404);
    }

    const allowedNext = ALLOWED_STATUS_TRANSITIONS[existing.status] || [];
    throw new AppError(
      `Invalid status transition from "${existing.status}" to "${nextStatus}".`,
      400,
      [
        {
          field: 'status',
          message:
            allowedNext.length > 0
              ? `Allowed transitions from "${existing.status}": ${allowedNext.join(', ')}`
              : `Order in "${existing.status}" state cannot be changed`,
        },
      ]
    );
  }

  invalidateStatsCache();
  emitOrderUpdated({
    orderId: updated._id,
    userId: updated.user,
    status: updated.status,
    paymentStatus: updated.paymentStatus,
  });
  emitStatsChanged();

  return sendSuccess(
    res,
    { order: formatOrder(updated) },
    'Order status updated successfully',
    200
  );
});

const markOrderPaid = asyncHandler(async (req, res) => {
  // Atomic conditional update: COD + Delivered + unpaid only
  const updated = await Order.findOneAndUpdate(
    {
      _id: req.params.id,
      paymentMethod: 'COD',
      status: 'Delivered',
      paymentStatus: { $in: ['Pending', 'Failed'] },
    },
    {
      $set: {
        paymentStatus: 'Paid',
        paidAt: new Date(),
      },
    },
    { new: true }
  )
    .select(ORDER_LIST_SELECT)
    .populate('user', 'username email')
    .populate('restaurant', 'firmName')
    .lean();

  if (!updated) {
    const existing = await Order.findById(req.params.id)
      .select('paymentMethod status paymentStatus')
      .lean();
    if (!existing) {
      throw new AppError('Order not found', 404);
    }
    if (existing.paymentMethod !== 'COD') {
      throw new AppError(
        'Only Cash on Delivery (COD) orders can be manually marked as paid.',
        400
      );
    }
    if (existing.paymentStatus === 'Paid') {
      throw new AppError('Order is already marked as Paid.', 409);
    }
    if (existing.status !== 'Delivered') {
      throw new AppError(
        'COD orders can only be marked as paid after the order is Delivered.',
        400
      );
    }
    throw new AppError('Refunded orders cannot be marked as paid.', 400);
  }

  invalidateStatsCache();
  emitOrderUpdated({
    orderId: updated._id,
    userId: updated.user,
    status: updated.status,
    paymentStatus: updated.paymentStatus,
  });
  emitStatsChanged();

  return sendSuccess(
    res,
    { order: formatOrder(updated) },
    'COD order marked as Paid',
    200
  );
});

const refundOrder = asyncHandler(async (req, res) => {
  const { reason } = req.body;

  // Atomic conditional update: only Paid orders can transition to Refunded
  const updated = await Order.findOneAndUpdate(
    {
      _id: req.params.id,
      paymentStatus: 'Paid',
    },
    {
      $set: {
        paymentStatus: 'Refunded',
        refundReason: reason,
      },
    },
    { new: true }
  )
    .select(ORDER_LIST_SELECT)
    .populate('user', 'username email')
    .populate('restaurant', 'firmName')
    .lean();

  if (!updated) {
    const existing = await Order.findById(req.params.id)
      .select('paymentStatus')
      .lean();
    if (!existing) {
      throw new AppError('Order not found', 404);
    }
    if (existing.paymentStatus === 'Refunded') {
      throw new AppError('Order has already been refunded.', 400);
    }
    throw new AppError(
      `Only Paid orders can be refunded. Current payment status is "${existing.paymentStatus}".`,
      400
    );
  }

  invalidateStatsCache();
  emitOrderUpdated({
    orderId: updated._id,
    userId: updated.user,
    status: updated.status,
    paymentStatus: updated.paymentStatus,
  });
  emitStatsChanged();

  return sendSuccess(
    res,
    { order: formatOrder(updated) },
    'Order marked as Refunded',
    200
  );
});

module.exports = {
  createOrderSchema,
  switchPaymentMethodSchema,
  updateStatusSchema,
  refundOrderSchema,
  parseDateBoundary,
  createOrder,
  getMyOrders,
  getMyOrderById,
  cancelMyOrder,
  switchOrderPaymentMethod,
  getAdminOrders,
  getAdminOrderById,
  updateAdminOrderStatus,
  markOrderPaid,
  refundOrder,
};
