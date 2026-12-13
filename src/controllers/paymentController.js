const crypto = require('crypto');
const Joi = require('joi');
const { env } = require('../config/env');
const { getRazorpayInstance } = require('../config/razorpay');
const { Order } = require('../models/Order');
const { AppError, sendSuccess, formatOrder } = require('../utils/apiResponse');
const { invalidateStatsCache } = require('../utils/statsCache');
const { objectIdField } = require('../middleware/validate');
const { emitOrderUpdated, emitStatsChanged } = require('../realtime');
const asyncHandler = require('../utils/asyncHandler');

const ORDER_LIST_SELECT =
  '_id user restaurant items address subtotal deliveryFee gst totalAmount status paymentMethod paymentStatus razorpayOrderId razorpayPaymentId paidAt refundReason createdAt updatedAt';

const verifyPaymentSchema = Joi.object({
  orderId: objectIdField('orderId').required(),
  razorpay_order_id: Joi.string().trim().min(1).max(120).required(),
  razorpay_payment_id: Joi.string().trim().min(1).max(120).required(),
  razorpay_signature: Joi.string().trim().min(1).max(256).required(),
});

const retryPaymentSchema = Joi.object({
  orderId: objectIdField('orderId').required(),
});

function timingSafeCompareHex(expectedHex, providedSignature) {
  if (
    typeof expectedHex !== 'string' ||
    typeof providedSignature !== 'string' ||
    !expectedHex ||
    !providedSignature
  ) {
    return false;
  }

  const expectedBuf = Buffer.from(expectedHex, 'utf8');
  const providedBuf = Buffer.from(providedSignature.trim(), 'utf8');

  if (expectedBuf.length !== providedBuf.length) {
    return false;
  }

  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

const verifyPayment = asyncHandler(async (req, res) => {
  const {
    orderId,
    razorpay_order_id,
    razorpay_payment_id,
    razorpay_signature,
  } = req.body;

  if (!env.razorpay.keySecret) {
    throw new AppError(
      'Razorpay payment verification is not configured. Please set RAZORPAY_KEY_SECRET.',
      503
    );
  }

  const order = await Order.findById(orderId)
    .select('_id user paymentMethod paymentStatus status razorpayOrderId')
    .lean();
  if (!order) {
    throw new AppError('Order not found', 404);
  }

  if (String(order.user) !== String(req.user._id)) {
    throw new AppError('You are not authorized to verify payment for this order', 403);
  }

  if (order.paymentMethod !== 'RAZORPAY') {
    throw new AppError('Payment verification is only valid for RAZORPAY orders.', 400);
  }

  if (order.paymentStatus === 'Paid') {
    throw new AppError('Order payment has already been verified and marked as Paid.', 409);
  }

  if (order.status !== 'Processing') {
    throw new AppError(
      `Payment can only be verified while order status is Processing (current: "${order.status}").`,
      400
    );
  }

  if (!order.razorpayOrderId || order.razorpayOrderId !== razorpay_order_id) {
    throw new AppError('Razorpay order ID does not match this order.', 400, [
      {
        field: 'razorpay_order_id',
        message: 'Does not match the Razorpay order linked to this order',
      },
    ]);
  }

  // Verify HMAC SHA256 signature using timing-safe comparison
  const expectedSignature = crypto
    .createHmac('sha256', env.razorpay.keySecret)
    .update(`${razorpay_order_id}|${razorpay_payment_id}`)
    .digest('hex');

  if (!timingSafeCompareHex(expectedSignature, razorpay_signature)) {
    throw new AppError('Invalid Razorpay payment signature.', 400, [
      {
        field: 'razorpay_signature',
        message: 'Payment signature verification failed',
      },
    ]);
  }

  // Atomic conditional update so duplicate/concurrent verifications can never mark Paid twice
  const updated = await Order.findOneAndUpdate(
    {
      _id: order._id,
      user: req.user._id,
      paymentMethod: 'RAZORPAY',
      status: 'Processing',
      razorpayOrderId: razorpay_order_id,
      paymentStatus: { $in: ['Pending', 'Failed'] },
    },
    {
      $set: {
        paymentStatus: 'Paid',
        razorpayPaymentId: razorpay_payment_id,
        paidAt: new Date(),
      },
    },
    { new: true }
  )
    .select(ORDER_LIST_SELECT)
    .populate('restaurant', 'firmName')
    .lean();

  if (!updated) {
    const latest = await Order.findById(order._id).select('paymentStatus').lean();
    if (latest && latest.paymentStatus === 'Paid') {
      throw new AppError(
        'Order payment has already been verified and marked as Paid.',
        409
      );
    }
    throw new AppError('Order is no longer eligible for payment verification.', 400);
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
    'Payment verified successfully',
    200
  );
});

const retryPayment = asyncHandler(async (req, res) => {
  const { orderId } = req.body;

  const order = await Order.findById(orderId)
    .select('_id user paymentMethod paymentStatus status totalAmount')
    .lean();
  if (!order) {
    throw new AppError('Order not found', 404);
  }

  if (String(order.user) !== String(req.user._id)) {
    throw new AppError('You are not authorized to retry payment for this order', 403);
  }

  if (order.paymentMethod !== 'RAZORPAY') {
    throw new AppError('Payment retry is only allowed for RAZORPAY orders.', 400);
  }

  if (order.paymentStatus === 'Paid') {
    throw new AppError('Order is already paid.', 409);
  }

  if (order.status !== 'Processing') {
    throw new AppError(
      `Payment can only be retried while order status is Processing (current: "${order.status}").`,
      400
    );
  }

  if (!['Pending', 'Failed'].includes(order.paymentStatus)) {
    throw new AppError(
      `Payment cannot be retried when payment status is "${order.paymentStatus}".`,
      400
    );
  }

  const razorpay = getRazorpayInstance();
  const amountInPaise = Math.round(order.totalAmount * 100);
  const receipt = `retry_${Date.now()}_${String(order._id).slice(-6)}`;

  const rzpOrder = await razorpay.orders.create({
    amount: amountInPaise,
    currency: 'INR',
    receipt,
    notes: {
      orderId: String(order._id),
      userId: String(req.user._id),
    },
  });

  const updated = await Order.findOneAndUpdate(
    {
      _id: order._id,
      user: req.user._id,
      paymentMethod: 'RAZORPAY',
      status: 'Processing',
      paymentStatus: { $in: ['Pending', 'Failed'] },
    },
    {
      $set: {
        razorpayOrderId: rzpOrder.id,
        paymentStatus: 'Pending',
      },
    },
    { new: true }
  )
    .select('_id user status paymentStatus')
    .lean();

  if (!updated) {
    const latest = await Order.findById(order._id).select('paymentStatus').lean();
    if (latest && latest.paymentStatus === 'Paid') {
      throw new AppError('Order is already paid.', 409);
    }
    throw new AppError('Order is no longer eligible for payment retry.', 400);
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
    {
      razorpayOrder: {
        id: rzpOrder.id,
        amount: rzpOrder.amount,
        currency: rzpOrder.currency || 'INR',
      },
    },
    'New Razorpay order created for retry',
    200
  );
});

const handleWebhook = asyncHandler(async (req, res) => {
  if (!env.razorpay.webhookSecret) {
    throw new AppError(
      'Razorpay webhook secret is not configured. Please set RAZORPAY_WEBHOOK_SECRET.',
      503
    );
  }

  const signature = req.get('x-razorpay-signature');
  if (!signature) {
    throw new AppError('Missing x-razorpay-signature header', 400, [
      { field: 'x-razorpay-signature', message: 'Webhook signature header is required' },
    ]);
  }

  const rawBody = Buffer.isBuffer(req.body)
    ? req.body
    : Buffer.from(
        typeof req.body === 'string' ? req.body : JSON.stringify(req.body || {}),
        'utf8'
      );

  const expectedSignature = crypto
    .createHmac('sha256', env.razorpay.webhookSecret)
    .update(rawBody)
    .digest('hex');

  if (!timingSafeCompareHex(expectedSignature, signature)) {
    throw new AppError('Invalid Razorpay webhook signature', 400, [
      { field: 'x-razorpay-signature', message: 'Webhook signature verification failed' },
    ]);
  }

  let eventPayload;
  try {
    eventPayload = JSON.parse(rawBody.toString('utf8'));
  } catch (_err) {
    throw new AppError('Malformed JSON webhook payload', 400);
  }

  const eventType = eventPayload && eventPayload.event;
  const paymentEntity =
    eventPayload &&
    eventPayload.payload &&
    eventPayload.payload.payment &&
    eventPayload.payload.payment.entity;

  const rzpOrderId = paymentEntity && paymentEntity.order_id;
  const rzpPaymentId = paymentEntity && paymentEntity.id;

  if (eventType === 'payment.captured' && rzpOrderId) {
    // Idempotent atomic update: never marks Paid twice and never overwrites Refunded
    const updated = await Order.findOneAndUpdate(
      {
        razorpayOrderId: rzpOrderId,
        paymentMethod: 'RAZORPAY',
        paymentStatus: { $in: ['Pending', 'Failed'] },
      },
      {
        $set: {
          paymentStatus: 'Paid',
          razorpayPaymentId: rzpPaymentId || null,
          paidAt: new Date(),
        },
      },
      { new: true }
    )
      .select('_id user status paymentStatus')
      .lean();

    if (updated) {
      invalidateStatsCache();
      emitOrderUpdated({
        orderId: updated._id,
        userId: updated.user,
        status: updated.status,
        paymentStatus: updated.paymentStatus,
      });
      emitStatsChanged();
    }
  } else if (eventType === 'payment.failed' && rzpOrderId) {
    // Idempotent atomic update: only mark Failed if still Pending (never downgrade Paid/Refunded)
    const updated = await Order.findOneAndUpdate(
      {
        razorpayOrderId: rzpOrderId,
        paymentMethod: 'RAZORPAY',
        paymentStatus: 'Pending',
      },
      {
        $set: {
          paymentStatus: 'Failed',
        },
      },
      { new: true }
    )
      .select('_id user status paymentStatus')
      .lean();

    if (updated) {
      invalidateStatsCache();
      emitOrderUpdated({
        orderId: updated._id,
        userId: updated.user,
        status: updated.status,
        paymentStatus: updated.paymentStatus,
      });
      emitStatsChanged();
    }
  }

  return sendSuccess(res, { received: true }, 'Webhook processed', 200);
});

module.exports = {
  verifyPaymentSchema,
  retryPaymentSchema,
  verifyPayment,
  retryPayment,
  handleWebhook,
};
