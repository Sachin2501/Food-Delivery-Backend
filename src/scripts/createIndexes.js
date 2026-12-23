const { connectDB, getDB, disconnectDB } = require('../config/db');

const INDEX_SPECS = [
  {
    collection: 'users',
    indexes: [
      { key: { email: 1 }, options: { unique: true, name: 'email_1' } },
      { key: { username: 1 }, options: { name: 'username_1' } },
      { key: { role: 1 }, options: { name: 'role_1' } },
      { key: { createdAt: -1 }, options: { name: 'createdAt_-1' } },
      {
        key: { passwordResetTokenHash: 1 },
        options: {
          name: 'passwordResetTokenHash_1',
          partialFilterExpression: { passwordResetTokenHash: { $type: 'string' } },
        },
      },
    ],
  },
  {
    collection: 'vendors',
    indexes: [
      { key: { createdAt: -1 }, options: { name: 'createdAt_-1' } },
      { key: { region: 1 }, options: { name: 'region_1' } },
      { key: { firmName: 1 }, options: { name: 'firmName_1' } },
      { key: { area: 1 }, options: { name: 'area_1' } },
      {
        key: { firmName: 'text', area: 'text', region: 'text' },
        options: { name: 'vendor_text_search' },
      },
    ],
  },
  {
    collection: 'products',
    indexes: [
      { key: { vendorId: 1, category: 1 }, options: { name: 'vendorId_1_category_1' } },
      { key: { vendorId: 1, isAvailable: 1 }, options: { name: 'vendorId_1_isAvailable_1' } },
      { key: { vendorId: 1, createdAt: -1 }, options: { name: 'vendorId_1_createdAt_-1' } },
      { key: { createdAt: -1 }, options: { name: 'createdAt_-1' } },
      {
        key: { productName: 'text', description: 'text' },
        options: { name: 'product_text_search' },
      },
    ],
  },
  {
    collection: 'orders',
    indexes: [
      { key: { user: 1, createdAt: -1 }, options: { name: 'user_1_createdAt_-1' } },
      { key: { restaurant: 1, status: 1 }, options: { name: 'restaurant_1_status_1' } },
      { key: { status: 1 }, options: { name: 'status_1' } },
      { key: { paymentStatus: 1 }, options: { name: 'paymentStatus_1' } },
      { key: { paymentMethod: 1, createdAt: -1 }, options: { name: 'paymentMethod_1_createdAt_-1' } },
      { key: { createdAt: -1 }, options: { name: 'createdAt_-1' } },
      {
        key: { razorpayOrderId: 1 },
        options: {
          name: 'razorpayOrderId_1',
          partialFilterExpression: { razorpayOrderId: { $type: 'string' } },
        },
      },
      { key: { 'items.productId': 1, status: 1 }, options: { name: 'items.productId_1_status_1' } },
      { key: { 'address.phone': 1 }, options: { name: 'address.phone_1' } },
      {
        key: { user: 1, idempotencyKey: 1 },
        options: {
          name: 'user_1_idempotencyKey_1',
          unique: true,
          partialFilterExpression: { idempotencyKey: { $type: 'string' } },
        },
      },
    ],
  },
  {
    collection: 'loginlockouts',
    indexes: [
      { key: { keyHash: 1 }, options: { unique: true, name: 'keyHash_1' } },
      // expiresAt stores the 900s (15 min) expiry timestamp; expireAfterSeconds: 0 purges at expiresAt
      { key: { expiresAt: 1 }, options: { expireAfterSeconds: 0, name: 'expiresAt_1' } },
    ],
  },
];

async function syncAllIndexes() {
  const db = getDB();
  const summary = [];

  for (const spec of INDEX_SPECS) {
    const collection = db.collection(spec.collection);

    for (const { key, options } of spec.indexes) {
      await collection.createIndex(key, options);
    }

    const indexes = await collection.indexes();
    summary.push({
      collection: spec.collection,
      count: indexes.length,
    });
  }

  // Explicitly verify the unique index on users.email exists
  const userIndexes = await db.collection('users').indexes();
  const hasUniqueEmailIndex = userIndexes.some(
    (idx) => idx.key && idx.key.email === 1 && idx.unique === true
  );

  if (!hasUniqueEmailIndex) {
    throw new Error('Verification failed: unique index on users.email was not found.');
  }

  return summary;
}

async function runCli() {
  await connectDB();
  const summary = await syncAllIndexes();
  for (const entry of summary) {
    console.log(`[db:indexes] ${entry.collection}: ${entry.count} indexes ready`);
  }
  console.log('[db:indexes] Verified unique index on users.email.');
  await disconnectDB();
}

if (require.main === module) {
  runCli()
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

module.exports = syncAllIndexes;
