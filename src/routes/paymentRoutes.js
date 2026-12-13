const express = require('express');
const {
  verifyPaymentSchema,
  retryPaymentSchema,
  verifyPayment,
  retryPayment,
} = require('../controllers/paymentController');
const { protect } = require('../middleware/auth');
const { validate } = require('../middleware/validate');

const router = express.Router();

// Note: POST /api/payment/webhook is mounted directly in src/app.js with express.raw()
// before the JSON body parser so HMAC SHA256 verification uses exact raw request bytes.
router.post('/verify', protect, validate(verifyPaymentSchema), verifyPayment);
router.post('/retry', protect, validate(retryPaymentSchema), retryPayment);

module.exports = router;
