const express = require('express');
const {
  registerSchema,
  loginSchema,
  changePasswordSchema,
  register,
  login,
  getMe,
  changePassword,
} = require('../controllers/authController');
const { protect } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const {
  registerHourlyLimiter,
  registerDailyLimiter,
  loginRateLimiter,
} = require('../middleware/rateLimiter');

const router = express.Router();

router.post(
  '/register',
  registerHourlyLimiter,
  registerDailyLimiter,
  validate(registerSchema),
  register
);
router.post('/login', loginRateLimiter, validate(loginSchema), login);
router.post(
  '/change-password',
  loginRateLimiter,
  protect,
  validate(changePasswordSchema),
  changePassword
);
router.get('/me', protect, getMe);

module.exports = router;
