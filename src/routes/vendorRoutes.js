const express = require('express');
const {
  getPublicVendors,
  getVendorById,
} = require('../controllers/vendorController');
const { validateObjectId } = require('../middleware/validate');
const { setPublicCatalogCache } = require('../middleware/cacheControl');

const router = express.Router();

router.get('/', setPublicCatalogCache, getPublicVendors);
router.get('/:id', validateObjectId('id'), setPublicCatalogCache, getVendorById);

module.exports = router;
