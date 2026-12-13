const HARD_MAX_LIMIT = 50;
const DEFAULT_LIMIT = 20;

class AppError extends Error {
  constructor(message, statusCode = 500, errors = []) {
    super(message);
    this.statusCode = statusCode;
    this.errors = Array.isArray(errors) ? errors : [];
    this.isOperational = true;
    Error.captureStackTrace(this, this.constructor);
  }
}

function sendSuccess(res, data = {}, message = 'OK', statusCode = 200) {
  return res.status(statusCode).json({
    success: true,
    message,
    data,
  });
}

function sendError(res, message = 'Internal server error', statusCode = 500, errors = []) {
  return res.status(statusCode).json({
    success: false,
    message,
    errors: Array.isArray(errors) ? errors : [],
  });
}

function parsePagination(
  query = {},
  defaultLimit = DEFAULT_LIMIT,
  maxLimit = HARD_MAX_LIMIT
) {
  const effectiveMax = Math.min(Math.max(1, maxLimit), HARD_MAX_LIMIT);
  const effectiveDefault = Math.min(Math.max(1, defaultLimit), effectiveMax);

  const rawPage = parseInt(query.page, 10);
  const rawLimit = parseInt(query.limit, 10);

  const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;
  const limit =
    Number.isFinite(rawLimit) && rawLimit > 0
      ? Math.min(rawLimit, effectiveMax)
      : effectiveDefault;
  const skip = (page - 1) * limit;

  return { page, limit, skip };
}

function buildPaginationMeta(total, page, limit) {
  return {
    page,
    limit,
    total,
    totalPages: Math.ceil(total / limit) || 1,
  };
}

function formatOrder(orderDoc, overrides = {}) {
  if (!orderDoc) return null;
  const order = typeof orderDoc.toObject === 'function' ? orderDoc.toObject() : orderDoc;

  const userSource = overrides.user || order.user;
  const user =
    userSource && typeof userSource === 'object' && (userSource._id || userSource.id)
      ? {
          id: String(userSource._id || userSource.id),
          username: userSource.username,
          email: userSource.email,
        }
      : userSource
      ? { id: String(userSource) }
      : null;

  const restaurantSource = overrides.restaurant || order.restaurant;
  const restaurant =
    restaurantSource && typeof restaurantSource === 'object' && restaurantSource._id
      ? {
          _id: String(restaurantSource._id),
          firmName: restaurantSource.firmName,
        }
      : restaurantSource
      ? { _id: String(restaurantSource) }
      : null;

  return {
    _id: String(order._id),
    user,
    restaurant,
    items: (order.items || []).map((item) => ({
      productId: String(item.productId),
      productName: item.productName,
      price: item.price,
      quantity: item.quantity,
    })),
    address: {
      name: order.address.name,
      phone: order.address.phone,
      line1: order.address.line1,
      city: order.address.city,
      pincode: order.address.pincode,
    },
    subtotal: order.subtotal,
    deliveryFee: order.deliveryFee,
    gst: order.gst,
    totalAmount: order.totalAmount,
    status: order.status,
    paymentMethod: order.paymentMethod,
    paymentStatus: order.paymentStatus,
    razorpayOrderId: order.razorpayOrderId || null,
    razorpayPaymentId: order.razorpayPaymentId || null,
    paidAt: order.paidAt ? new Date(order.paidAt).toISOString() : null,
    refundReason: order.refundReason || null,
    createdAt: order.createdAt ? new Date(order.createdAt).toISOString() : null,
    updatedAt: order.updatedAt ? new Date(order.updatedAt).toISOString() : null,
  };
}

module.exports = {
  HARD_MAX_LIMIT,
  DEFAULT_LIMIT,
  AppError,
  sendSuccess,
  sendError,
  parsePagination,
  buildPaginationMeta,
  formatOrder,
};
