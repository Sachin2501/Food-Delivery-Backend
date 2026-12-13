const { connectDB, disconnectDB } = require('../config/db');
const { Order } = require('../models/Order');

const DEFAULT_RETENTION_DAYS = 90;
const MIN_RETENTION_DAYS = 7;

function parseArgs(argv = process.argv.slice(2)) {
  const dryRun = argv.includes('--dry-run');
  let days = Number(process.env.CANCELLED_RETENTION_DAYS) || DEFAULT_RETENTION_DAYS;

  for (const arg of argv) {
    if (arg.startsWith('--days=')) {
      const parsed = Number(arg.split('=')[1]);
      if (Number.isFinite(parsed)) {
        days = parsed;
      }
    }
  }

  if (!Number.isFinite(days) || days < MIN_RETENTION_DAYS) {
    throw new Error(
      `Retention period must be at least ${MIN_RETENTION_DAYS} days (received: ${days}).`
    );
  }

  return { days: Math.floor(days), dryRun };
}

async function cleanupCancelledOrders({ days = DEFAULT_RETENTION_DAYS, dryRun = false } = {}) {
  const cutoffDate = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

  // Never delete Paid or Refunded orders even if Cancelled (preserves financial ledger)
  const filter = {
    status: 'Cancelled',
    paymentStatus: { $in: ['Pending', 'Failed'] },
    createdAt: { $lt: cutoffDate },
  };

  if (dryRun) {
    const matched = await Order.countDocuments(filter);
    return { dryRun: true, days, cutoffDate, matched, deletedCount: 0 };
  }

  const result = await Order.deleteMany(filter);
  return {
    dryRun: false,
    days,
    cutoffDate,
    matched: result.deletedCount,
    deletedCount: result.deletedCount,
  };
}

async function run() {
  const options = parseArgs();
  await connectDB();

  const result = await cleanupCancelledOrders(options);
  if (result.dryRun) {
    console.log(
      `[db:cleanup-cancelled] DRY RUN: ${result.matched} unpaid Cancelled order(s) older than ${result.days} days (before ${result.cutoffDate.toISOString()}) would be deleted.`
    );
  } else {
    console.log(
      `[db:cleanup-cancelled] Deleted ${result.deletedCount} unpaid Cancelled order(s) older than ${result.days} days (before ${result.cutoffDate.toISOString()}).`
    );
  }

  await disconnectDB();
}

if (require.main === module) {
  run()
    .then(() => process.exit(0))
    .catch(async (err) => {
      console.error('[db:cleanup-cancelled] Failed:', err.message);
      try {
        await disconnectDB();
      } catch (_e) {
        // ignore disconnect errors during failure
      }
      process.exit(1);
    });
}

module.exports = {
  cleanupCancelledOrders,
  parseArgs,
};
