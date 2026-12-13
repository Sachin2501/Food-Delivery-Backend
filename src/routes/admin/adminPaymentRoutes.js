const express = require('express');
const { getAdminPayments } = require('../../controllers/adminController');
const { protect, adminOnly } = require('../../middleware/auth');

const router = express.Router();

router.use(protect, adminOnly);

router.get('/', getAdminPayments);

module.exports = router;
