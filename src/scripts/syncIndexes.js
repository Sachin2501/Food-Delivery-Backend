const { connectDB, disconnectDB } = require('../config/db');
const { User } = require('../models/User');
const { Vendor } = require('../models/Vendor');
const { Product } = require('../models/Product');
const { Order } = require('../models/Order');
const { LoginLockout } = require('../models/LoginLockout');

const MODELS = [User, Vendor, Product, Order, LoginLockout];

async function syncAllIndexes() {
  const summary = [];

  for (const Model of MODELS) {
    await Model.syncIndexes();
    const indexes = await Model.collection.indexes();
    summary.push({
      model: Model.modelName,
      collection: Model.collection.name,
      indexes: indexes.map((idx) => ({
        name: idx.name,
        key: idx.key,
        unique: Boolean(idx.unique),
        expireAfterSeconds: idx.expireAfterSeconds,
      })),
    });
  }

  // Explicitly confirm the unique index on User.email exists
  const userIndexes = await User.collection.indexes();
  const hasUniqueEmailIndex = userIndexes.some(
    (idx) => idx.key && idx.key.email === 1 && idx.unique === true
  );

  if (!hasUniqueEmailIndex) {
    throw new Error('Verification failed: unique index on User.email was not found.');
  }

  return summary;
}

async function run() {
  await connectDB();
  const summary = await syncAllIndexes();

  for (const entry of summary) {
    console.log(
      `[db:indexes] ${entry.model} (${entry.collection}): ${entry.indexes.length} indexes synced`
    );
  }
  console.log('[db:indexes] Verified unique index on User.email.');

  await disconnectDB();
}

if (require.main === module) {
  run()
    .then(() => process.exit(0))
    .catch(async (err) => {
      console.error('[db:indexes] Failed:', err.message);
      try {
        await disconnectDB();
      } catch (_e) {
        // ignore disconnect errors during failure
      }
      process.exit(1);
    });
}

module.exports = {
  syncAllIndexes,
};
