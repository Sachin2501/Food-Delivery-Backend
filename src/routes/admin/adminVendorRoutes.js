const express = require('express');
const {
  getAdminVendors,
  createVendor,
  updateVendor,
  deleteVendor,
} = require('../../controllers/vendorController');
const { protect, adminOnly } = require('../../middleware/auth');
const { validateObjectId } = require('../../middleware/validate');
const { uploadSingleImage } = require('../../middleware/upload');
const { adminUploadRateLimiter } = require('../../middleware/rateLimiter');

const router = express.Router();

router.use(protect, adminOnly);

router.get('/', getAdminVendors);
router.post('/', adminUploadRateLimiter, uploadSingleImage('image'), createVendor);
router.put(
  '/:id',
  validateObjectId('id'),
  adminUploadRateLimiter,
  uploadSingleImage('image'),
  updateVendor
);
router.delete('/:id', validateObjectId('id'), deleteVendor);

module.exports = router;
