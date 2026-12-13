const express = require('express');
const { getAdminUsers } = require('../../controllers/adminController');
const { protect, adminOnly } = require('../../middleware/auth');

const router = express.Router();

router.use(protect, adminOnly);

router.get('/', getAdminUsers);

module.exports = router;
