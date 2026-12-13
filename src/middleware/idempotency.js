const { Order } = require('../models/Order');
const { AppError, sendSuccess, formatOrder } = require('../utils/apiResponse');
const asyncHandler = require('../utils/asyncHandler');

const checkOrderIdempotency = asyncHandler(async (req, res, next) => {
  const rawKey = req.get('Idempotency-Key');

  if (!rawKey) {
    return next();
  }

  const key = rawKey.trim();
  if (!key || key.length > 128) {
    throw new AppError('Invalid Idempotency-Key header', 400, [
      {
        field: 'Idempotency-Key',
        message: 'Idempotency-Key must be between 1 and 128 characters',
      },
    ]);
  }

  req.idempotencyKey = key;

  // Reuse req.user instead of populating user again
  const existingOrder = await Order.findOne({
    user: req.user._id,
    idempotencyKey: key,
  })
    .populate('restaurant', 'firmName')
    .lean();

  if (!existingOrder) {
    return next();
  }

  const responseData = {
    order: formatOrder(existingOrder, { user: req.user }),
  };

  if (existingOrder.paymentMethod === 'RAZORPAY' && existingOrder.razorpayOrderId) {
    responseData.razorpayOrder = {
      id: existingOrder.razorpayOrderId,
      amount: Math.round(existingOrder.totalAmount * 100),
      currency: 'INR',
    };
  }

  return sendSuccess(res, responseData, 'Order already exists for this Idempotency-Key', 200);
});

module.exports = {
  checkOrderIdempotency,
};
