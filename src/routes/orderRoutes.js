const express = require('express');
const {
  createOrderSchema,
  switchPaymentMethodSchema,
  createOrder,
  getMyOrders,
  getMyOrderById,
  cancelMyOrder,
  switchOrderPaymentMethod,
} = require('../controllers/orderController');
const { protect } = require('../middleware/auth');
const { validate, validateObjectId } = require('../middleware/validate');
const { checkOrderIdempotency } = require('../middleware/idempotency');
const { orderRateLimiter } = require('../middleware/rateLimiter');

const router = express.Router();

router.use(protect);

router.post(
  '/',
  orderRateLimiter,
  checkOrderIdempotency,
  validate(createOrderSchema),
  createOrder
);
router.get('/my', getMyOrders);
router.get('/:id', validateObjectId('id'), getMyOrderById);
router.patch('/:id/cancel', validateObjectId('id'), cancelMyOrder);
router.patch(
  '/:id/payment-method',
  validateObjectId('id'),
  validate(switchPaymentMethodSchema),
  switchOrderPaymentMethod
);

module.exports = router;
