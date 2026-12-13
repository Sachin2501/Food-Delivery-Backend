const {
  Order,
  PAYMENT_METHODS,
  PAYMENT_STATUSES,
} = require('../models/Order');
const { User } = require('../models/User');
const { parseDateBoundary } = require('./orderController');
const {
  HARD_MAX_LIMIT,
  AppError,
  sendSuccess,
  parsePagination,
  buildPaginationMeta,
  formatOrder,
} = require('../utils/apiResponse');
const { roundMoney } = require('../utils/orderPricing');
const { getCachedStats, setCachedStats } = require('../utils/statsCache');
const { buildPrefixRegex } = require('../middleware/validate');
const asyncHandler = require('../utils/asyncHandler');

const RECENT_ORDERS_SELECT =
  '_id user restaurant items address subtotal deliveryFee gst totalAmount status paymentMethod paymentStatus razorpayOrderId razorpayPaymentId paidAt refundReason createdAt updatedAt';

const PAYMENTS_SELECT =
  '_id user address.name paymentMethod paymentStatus totalAmount razorpayPaymentId paidAt';

function getUtcDateKey(date) {
  return date.toISOString().slice(0, 10);
}

const getDashboardStats = asyncHandler(async (req, res) => {
  const requestedDays = Number(req.query.days) === 30 ? 30 : 7;
  const cacheKey = `dashboard_stats_${requestedDays}`;

  const cached = getCachedStats(cacheKey);
  if (cached) {
    return sendSuccess(res, cached, 'OK', 200);
  }

  // Compute UTC midnight start boundary for the last N days (inclusive of today)
  const todayUtc = new Date();
  todayUtc.setUTCHours(0, 0, 0, 0);

  const startDate = new Date(todayUtc);
  startDate.setUTCDate(startDate.getUTCDate() - (requestedDays - 1));

  // Collapse 4 separate Order aggregations into a single $facet pass + 1 lean recentOrders query
  const [facetResults, recentOrderDocs] = await Promise.all([
    Order.aggregate([
      {
        $facet: {
          summary: [
            {
              $group: {
                _id: null,
                totalOrders: { $sum: 1 },
                activeOrders: {
                  $sum: {
                    $cond: [
                      { $in: ['$status', ['Processing', 'Out for Delivery']] },
                      1,
                      0,
                    ],
                  },
                },
                // Revenue counts ONLY Paid orders (strictly excludes Pending, Failed, Refunded)
                totalRevenue: {
                  $sum: {
                    $cond: [{ $eq: ['$paymentStatus', 'Paid'] }, '$totalAmount', 0],
                  },
                },
                pendingCodAmount: {
                  $sum: {
                    $cond: [
                      {
                        $and: [
                          { $eq: ['$paymentMethod', 'COD'] },
                          { $eq: ['$paymentStatus', 'Pending'] },
                          { $ne: ['$status', 'Cancelled'] },
                        ],
                      },
                      '$totalAmount',
                      0,
                    ],
                  },
                },
                refundedAmount: {
                  $sum: {
                    $cond: [{ $eq: ['$paymentStatus', 'Refunded'] }, '$totalAmount', 0],
                  },
                },
              },
            },
          ],
          paymentMethodSplit: [
            {
              $group: {
                _id: '$paymentMethod',
                count: { $sum: 1 },
              },
            },
          ],
          ordersByDay: [
            {
              $match: {
                createdAt: { $gte: startDate },
              },
            },
            {
              $group: {
                _id: {
                  $dateToString: {
                    format: '%Y-%m-%d',
                    date: '$createdAt',
                    timezone: 'UTC',
                  },
                },
                orders: { $sum: 1 },
                revenue: {
                  $sum: {
                    $cond: [{ $eq: ['$paymentStatus', 'Paid'] }, '$totalAmount', 0],
                  },
                },
              },
            },
            { $sort: { _id: 1 } },
          ],
          topItems: [
            { $match: { status: { $ne: 'Cancelled' } } },
            { $unwind: '$items' },
            {
              $group: {
                _id: '$items.productId',
                productName: { $first: '$items.productName' },
                quantitySold: { $sum: '$items.quantity' },
              },
            },
            { $sort: { quantitySold: -1, productName: 1 } },
            { $limit: 5 },
          ],
        },
      },
    ]),

    Order.find({})
      .select(RECENT_ORDERS_SELECT)
      .populate('user', 'username email')
      .populate('restaurant', 'firmName')
      .sort({ createdAt: -1 })
      .limit(10)
      .lean(),
  ]);

  const facet = facetResults[0] || {};
  const summary = (facet.summary && facet.summary[0]) || {
    totalOrders: 0,
    activeOrders: 0,
    totalRevenue: 0,
    pendingCodAmount: 0,
    refundedAmount: 0,
  };

  const paymentMethodSplit = { COD: 0, RAZORPAY: 0 };
  for (const entry of facet.paymentMethodSplit || []) {
    if (entry._id === 'COD' || entry._id === 'RAZORPAY') {
      paymentMethodSplit[entry._id] = entry.count;
    }
  }

  // Zero-fill every day across the requested 7- or 30-day window
  const dayMap = new Map(
    (facet.ordersByDay || []).map((d) => [
      d._id,
      { orders: d.orders, revenue: roundMoney(d.revenue) },
    ])
  );

  const ordersByDay = [];
  for (let i = 0; i < requestedDays; i += 1) {
    const day = new Date(startDate);
    day.setUTCDate(startDate.getUTCDate() + i);
    const dateKey = getUtcDateKey(day);
    const found = dayMap.get(dateKey);

    ordersByDay.push({
      date: dateKey,
      orders: found ? found.orders : 0,
      revenue: found ? found.revenue : 0,
    });
  }

  const topItems = (facet.topItems || []).map((item) => ({
    productId: String(item._id),
    productName: item.productName,
    quantitySold: item.quantitySold,
  }));

  const payload = {
    totalOrders: summary.totalOrders,
    activeOrders: summary.activeOrders,
    totalRevenue: roundMoney(summary.totalRevenue),
    pendingCodAmount: roundMoney(summary.pendingCodAmount),
    refundedAmount: roundMoney(summary.refundedAmount),
    paymentMethodSplit,
    ordersByDay,
    topItems,
    recentOrders: recentOrderDocs.map((doc) => formatOrder(doc)),
  };

  setCachedStats(cacheKey, payload);

  return sendSuccess(res, payload, 'OK', 200);
});

const getAdminPayments = asyncHandler(async (req, res) => {
  const { method, status, from, to } = req.query;
  const { page, limit, skip } = parsePagination(req.query, 20, HARD_MAX_LIMIT);

  const baseFilter = {};

  if (method && String(method).trim()) {
    const val = String(method).trim();
    if (!PAYMENT_METHODS.includes(val)) {
      throw new AppError('Invalid payment method filter', 400, [
        { field: 'method', message: `Must be one of: ${PAYMENT_METHODS.join(', ')}` },
      ]);
    }
    baseFilter.paymentMethod = val;
  }

  const fromDate = parseDateBoundary(from, false);
  const toDate = parseDateBoundary(to, true);
  if (fromDate || toDate) {
    baseFilter.createdAt = {};
    if (fromDate) baseFilter.createdAt.$gte = fromDate;
    if (toDate) baseFilter.createdAt.$lte = toDate;
  }

  const listFilter = { ...baseFilter };
  if (status && String(status).trim()) {
    const val = String(status).trim();
    if (!PAYMENT_STATUSES.includes(val)) {
      throw new AppError('Invalid payment status filter', 400, [
        {
          field: 'status',
          message: `Must be one of: ${PAYMENT_STATUSES.join(', ')}`,
        },
      ]);
    }
    listFilter.paymentStatus = val;
  }

  const [orders, total, totalsResult] = await Promise.all([
    Order.find(listFilter)
      .select(PAYMENTS_SELECT)
      .populate('user', 'username')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    Order.countDocuments(listFilter),
    Order.aggregate([
      { $match: baseFilter },
      {
        $group: {
          _id: null,
          collected: {
            $sum: {
              $cond: [{ $eq: ['$paymentStatus', 'Paid'] }, '$totalAmount', 0],
            },
          },
          pendingCod: {
            $sum: {
              $cond: [
                {
                  $and: [
                    { $eq: ['$paymentMethod', 'COD'] },
                    { $eq: ['$paymentStatus', 'Pending'] },
                    { $ne: ['$status', 'Cancelled'] },
                  ],
                },
                '$totalAmount',
                0,
              ],
            },
          },
          refunded: {
            $sum: {
              $cond: [{ $eq: ['$paymentStatus', 'Refunded'] }, '$totalAmount', 0],
            },
          },
        },
      },
    ]),
  ]);

  const rawTotals = totalsResult[0] || {
    collected: 0,
    pendingCod: 0,
    refunded: 0,
  };

  const items = orders.map((order) => ({
    orderId: String(order._id),
    customerName:
      (order.user && order.user.username) ||
      (order.address && order.address.name) ||
      'Unknown',
    method: order.paymentMethod,
    status: order.paymentStatus,
    amount: order.totalAmount,
    razorpayPaymentId: order.razorpayPaymentId || null,
    paidAt: order.paidAt ? new Date(order.paidAt).toISOString() : null,
  }));

  return sendSuccess(
    res,
    {
      items,
      totals: {
        collected: roundMoney(rawTotals.collected),
        pendingCod: roundMoney(rawTotals.pendingCod),
        refunded: roundMoney(rawTotals.refunded),
      },
      ...buildPaginationMeta(total, page, limit),
    },
    'OK',
    200
  );
});

const getAdminUsers = asyncHandler(async (req, res) => {
  const { search } = req.query;
  const { page, limit, skip } = parsePagination(req.query, 20, HARD_MAX_LIMIT);

  const filter = {};
  const prefixRegex = buildPrefixRegex(search);
  if (prefixRegex) {
    filter.$or = [{ username: prefixRegex }, { email: prefixRegex }];
  }

  const [users, total] = await Promise.all([
    User.find(filter)
      .select('_id username email role createdAt')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    User.countDocuments(filter),
  ]);

  const userIds = users.map((u) => u._id);
  const orderCounts =
    userIds.length > 0
      ? await Order.aggregate([
          { $match: { user: { $in: userIds } } },
          { $group: { _id: '$user', count: { $sum: 1 } } },
        ])
      : [];

  const countMap = new Map(orderCounts.map((c) => [String(c._id), c.count]));

  const items = users.map((u) => ({
    _id: String(u._id),
    username: u.username,
    email: u.email,
    role: u.role,
    ordersCount: countMap.get(String(u._id)) || 0,
    createdAt: u.createdAt ? new Date(u.createdAt).toISOString() : null,
  }));

  return sendSuccess(
    res,
    {
      items,
      ...buildPaginationMeta(total, page, limit),
    },
    'OK',
    200
  );
});

module.exports = {
  getDashboardStats,
  getAdminPayments,
  getAdminUsers,
};
