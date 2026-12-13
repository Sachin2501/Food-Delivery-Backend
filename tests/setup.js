const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { invalidateStatsCache } = require('../src/utils/statsCache');

// Configure deterministic test-only environment variables BEFORE requiring app/env
process.env.NODE_ENV = 'test';
process.env.PORT = '5001';
process.env.JWT_SECRET = 'test_jwt_secret_key_for_jest_suite_only_32chars';
process.env.JWT_EXPIRES_IN = '1h';
process.env.ADMIN_JWT_EXPIRES_IN = '30m';
process.env.CLIENT_URL = 'https://customer-demo.vercel.app';
process.env.ADMIN_URL = 'https://admin-demo.vercel.app';
process.env.RAZORPAY_KEY_ID = 'rzp_test_jest_key_id';
process.env.RAZORPAY_KEY_SECRET = 'rzp_test_jest_key_secret';
process.env.RAZORPAY_WEBHOOK_SECRET = 'rzp_test_jest_webhook_secret';
process.env.CLOUDINARY_CLOUD_NAME = 'test-cloud';
process.env.CLOUDINARY_API_KEY = 'test-api-key';
process.env.CLOUDINARY_API_SECRET = 'test-api-secret';

const { syncAllIndexes } = require('../src/scripts/syncIndexes');
const { resetRateLimiters } = require('../src/middleware/rateLimiter');

let mongoServer;

async function connectTestDB() {
  mongoServer = await MongoMemoryServer.create();
  const uri = mongoServer.getUri('food_delivery_v2_test');
  await mongoose.connect(uri);
  // Ensure text indexes, unique indexes, and TTL indexes are ready before tests run
  await syncAllIndexes();
}

async function clearTestDB() {
  invalidateStatsCache();
  await resetRateLimiters();
  const { collections } = mongoose.connection;
  for (const key of Object.keys(collections)) {
    await collections[key].deleteMany({});
  }
}

async function closeTestDB() {
  invalidateStatsCache();
  await resetRateLimiters();
  await mongoose.disconnect();
  if (mongoServer) {
    await mongoServer.stop();
  }
}

module.exports = {
  connectTestDB,
  clearTestDB,
  closeTestDB,
};
