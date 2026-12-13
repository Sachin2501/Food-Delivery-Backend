const express = require('express');
const {
  loginSchema,
  adminLogin,
  getAdminMe,
} = require('../../controllers/authController');
const { protect, adminOnly } = require('../../middleware/auth');
const { validate } = require('../../middleware/validate');
const { loginRateLimiter } = require('../../middleware/rateLimiter');

const router = express.Router();

// No public admin registration route — admins are created only via npm run seed:admin
router.post('/login', loginRateLimiter, validate(loginSchema), adminLogin);
router.get('/me', protect, adminOnly, getAdminMe);

module.exports = router;
