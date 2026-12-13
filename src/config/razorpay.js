const Razorpay = require('razorpay');
const { env } = require('./env');
const { AppError } = require('../utils/apiResponse');

let razorpayInstance = null;

function isRazorpayConfigured() {
  return Boolean(env.razorpay.keyId && env.razorpay.keySecret);
}

function getRazorpayInstance() {
  if (!isRazorpayConfigured()) {
    throw new AppError(
      'Razorpay payment service is not configured. Please set RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET.',
      503
    );
  }

  if (!razorpayInstance) {
    razorpayInstance = new Razorpay({
      key_id: env.razorpay.keyId,
      key_secret: env.razorpay.keySecret,
    });
  }

  return razorpayInstance;
}

module.exports = {
  isRazorpayConfigured,
  getRazorpayInstance,
};
