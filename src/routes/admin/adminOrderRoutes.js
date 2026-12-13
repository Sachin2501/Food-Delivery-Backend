const express = require('express');
const {
  updateStatusSchema,
  refundOrderSchema,
  getAdminOrders,
  getAdminOrderById,
  updateAdminOrderStatus,
  markOrderPaid,
  refundOrder,
} = require('../../controllers/orderController');
const { protect, adminOnly } = require('../../middleware/auth');
const { validate, validateObjectId } = require('../../middleware/validate');

const router = express.Router();

router.use(protect, adminOnly);

router.get('/', getAdminOrders);
router.get('/:id', validateObjectId('id'), getAdminOrderById);
router.patch(
  '/:id/status',
  validateObjectId('id'),
  validate(updateStatusSchema),
  updateAdminOrderStatus
);
router.patch('/:id/mark-paid', validateObjectId('id'), markOrderPaid);
router.patch(
  '/:id/refund',
  validateObjectId('id'),
  validate(refundOrderSchema),
  refundOrder
);

module.exports = router;
