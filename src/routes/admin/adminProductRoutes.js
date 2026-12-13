const express = require('express');
const {
  availabilitySchema,
  getAdminProducts,
  createProduct,
  updateProduct,
  toggleProductAvailability,
  deleteProduct,
} = require('../../controllers/productController');
const { protect, adminOnly } = require('../../middleware/auth');
const { validate, validateObjectId } = require('../../middleware/validate');
const { uploadSingleImage } = require('../../middleware/upload');
const { adminUploadRateLimiter } = require('../../middleware/rateLimiter');

const router = express.Router();

router.use(protect, adminOnly);

router.get('/', getAdminProducts);
router.post('/', adminUploadRateLimiter, uploadSingleImage('image'), createProduct);
router.put(
  '/:id',
  validateObjectId('id'),
  adminUploadRateLimiter,
  uploadSingleImage('image'),
  updateProduct
);
router.patch(
  '/:id/availability',
  validateObjectId('id'),
  validate(availabilitySchema),
  toggleProductAvailability
);
router.delete('/:id', validateObjectId('id'), deleteProduct);

module.exports = router;
