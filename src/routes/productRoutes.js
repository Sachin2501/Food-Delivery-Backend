const express = require('express');
const { getProductsByFirm } = require('../controllers/productController');
const { validateObjectId } = require('../middleware/validate');
const { setPublicCatalogCache } = require('../middleware/cacheControl');

const router = express.Router();

router.get(
  '/:firmId',
  validateObjectId('firmId'),
  setPublicCatalogCache,
  getProductsByFirm
);

module.exports = router;
