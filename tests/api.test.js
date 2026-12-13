const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const request = require('supertest');

// Load test environment variables and MongoDB memory server helpers FIRST
const { connectTestDB, clearTestDB, closeTestDB } = require('./setup');

// Mock Cloudinary upload so zero real network requests occur during tests
let mockUploadCounter = 0;
jest.mock('../src/config/cloudinary', () => ({
  cloudinary: {},
  isCloudinaryConfigured: jest.fn(() => true),
  uploadBufferToCloudinary: jest.fn(async (_buffer, folder) => {
    mockUploadCounter += 1;
    return `https://res.cloudinary.com/test-cloud/image/upload/v1/${folder}/mock_${mockUploadCounter}.jpg`;
  }),
}));

// Mock Razorpay SDK so zero real network requests occur during tests
let mockRzpOrderCounter = 0;
const mockRazorpayOrdersCreate = jest.fn(async ({ amount, currency }) => {
  mockRzpOrderCounter += 1;
  return {
    id: `order_mock_${mockRzpOrderCounter}`,
    amount,
    currency: currency || 'INR',
  };
});

jest.mock('../src/config/razorpay', () => ({
  isRazorpayConfigured: jest.fn(() => true),
  getRazorpayInstance: jest.fn(() => ({
    orders: {
      create: mockRazorpayOrdersCreate,
    },
  })),
}));

const app = require('../src/app');
const { User } = require('../src/models/User');
const { Vendor } = require('../src/models/Vendor');
const { Product } = require('../src/models/Product');
const { Order } = require('../src/models/Order');

const SAMPLE_JPG_BUFFER = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);

const VALID_ADDRESS = {
  name: 'Aarav Customer',
  phone: '9876543210',
  line1: '42 Indiranagar 100ft Rd',
  city: 'Bengaluru',
  pincode: '560038',
};

function signRazorpayPayment(razorpayOrderId, razorpayPaymentId) {
  return crypto
    .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
    .update(`${razorpayOrderId}|${razorpayPaymentId}`)
    .digest('hex');
}

function signRazorpayWebhook(rawBodyString) {
  return crypto
    .createHmac('sha256', process.env.RAZORPAY_WEBHOOK_SECRET)
    .update(rawBodyString)
    .digest('hex');
}

async function seedAdminUser(email = 'admin@example.com', password = 'AdminPassword@123') {
  const passwordHash = await bcrypt.hash(password, 10);
  const admin = await User.create({
    username: 'Super Admin',
    email,
    passwordHash,
    role: 'admin',
  });
  return { admin, email, password };
}

async function registerCustomer(
  username = 'Aarav Customer',
  email = 'aarav@example.com',
  password = 'Password@123'
) {
  const res = await request(app)
    .post('/api/auth/register')
    .send({ username, email, password });
  return {
    token: res.body.data.token,
    user: res.body.data.user,
    response: res,
  };
}

async function loginAdmin(email = 'admin@example.com', password = 'AdminPassword@123') {
  const res = await request(app)
    .post('/api/admin/auth/login')
    .send({ email, password });
  return {
    token: res.body.data.token,
    admin: res.body.data.admin,
    response: res,
  };
}

async function createVendorAndProducts() {
  const vendorA = await Vendor.create({
    firmName: 'Royal Biryani House',
    area: 'Indiranagar',
    region: ['South Indian', 'North Indian'],
    offer: '20% OFF',
    image: 'https://res.cloudinary.com/test-cloud/image/upload/v1/vendors/a.jpg',
  });

  const vendorB = await Vendor.create({
    firmName: 'Spice Garden Kitchen',
    area: 'Koramangala',
    region: ['North Indian'],
    offer: 'Flat Rs 50 OFF',
    image: 'https://res.cloudinary.com/test-cloud/image/upload/v1/vendors/b.jpg',
  });

  const dishA1 = await Product.create({
    productName: 'Chicken Dum Biryani',
    price: 200,
    description: 'Fragrant basmati rice with spiced chicken',
    category: 'Biryani',
    vendorId: vendorA._id,
    isAvailable: true,
    image: 'https://res.cloudinary.com/test-cloud/image/upload/v1/products/a1.jpg',
  });

  const dishA2 = await Product.create({
    productName: 'Paneer Tikka',
    price: 150,
    description: 'Char-grilled cottage cheese',
    category: 'Starters',
    vendorId: vendorA._id,
    isAvailable: true,
    image: 'https://res.cloudinary.com/test-cloud/image/upload/v1/products/a2.jpg',
  });

  const dishUnavailable = await Product.create({
    productName: 'Seasonal Halwa',
    price: 120,
    description: 'Currently sold out',
    category: 'Desserts',
    vendorId: vendorA._id,
    isAvailable: false,
    image: 'https://res.cloudinary.com/test-cloud/image/upload/v1/products/a3.jpg',
  });

  const dishOtherVendor = await Product.create({
    productName: 'Butter Chicken',
    price: 320,
    description: 'Rich tomato gravy',
    category: 'Non-Veg',
    vendorId: vendorB._id,
    isAvailable: true,
    image: 'https://res.cloudinary.com/test-cloud/image/upload/v1/products/b1.jpg',
  });

  return {
    vendorA,
    vendorB,
    dishA1,
    dishA2,
    dishUnavailable,
    dishOtherVendor,
  };
}

beforeAll(async () => {
  await connectTestDB();
}, 120000);

beforeEach(async () => {
  await clearTestDB();
  mockRazorpayOrdersCreate.mockClear();
});

afterAll(async () => {
  await closeTestDB();
});

describe('Food Delivery Backend — Full Contract v1.1 Test Suite', () => {
  describe('1. Health & Authentication', () => {
    test('GET /health returns 200 { status: "ok" }', async () => {
      const res = await request(app).get('/health');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        success: true,
        message: 'OK',
        data: { status: 'ok' },
      });
    });

    test('Customer signup succeeds (201), strips passwordHash, and rejects duplicate email (409)', async () => {
      const first = await registerCustomer('Priya', 'priya@test.com', 'Secret@123');
      expect(first.response.status).toBe(201);
      expect(first.response.body.success).toBe(true);
      expect(first.user.role).toBe('user');
      expect(first.user.passwordHash).toBeUndefined();

      const dup = await request(app).post('/api/auth/register').send({
        username: 'Priya 2',
        email: 'priya@test.com',
        password: 'Secret@123',
      });
      expect(dup.status).toBe(409);
      expect(dup.body.success).toBe(false);
    });

    test('Customer login succeeds (200) and wrong password returns 401', async () => {
      await registerCustomer('Rahul', 'rahul@test.com', 'Correct@123');

      const okRes = await request(app).post('/api/auth/login').send({
        email: 'rahul@test.com',
        password: 'Correct@123',
      });
      expect(okRes.status).toBe(200);
      expect(okRes.body.data.token).toBeTruthy();
      expect(okRes.body.data.user.email).toBe('rahul@test.com');

      const badRes = await request(app).post('/api/auth/login').send({
        email: 'rahul@test.com',
        password: 'WrongPassword',
      });
      expect(badRes.status).toBe(401);
      expect(badRes.body.success).toBe(false);
    });

    test('Missing token and expired JWT return 401', async () => {
      const { user } = await registerCustomer();

      const noTokenRes = await request(app).get('/api/auth/me');
      expect(noTokenRes.status).toBe(401);

      const expiredToken = jwt.sign(
        { id: user.id, role: 'user' },
        process.env.JWT_SECRET,
        { expiresIn: '-10s' }
      );
      const expiredRes = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${expiredToken}`);
      expect(expiredRes.status).toBe(401);
      expect(expiredRes.body.message).toMatch(/expired/i);
    });

    test('Customer token on /api/admin/* returns 403; admin login returns data.admin (no data.user)', async () => {
      await seedAdminUser();
      const { token: userToken } = await registerCustomer();

      const forbiddenRes = await request(app)
        .get('/api/admin/dashboard/stats')
        .set('Authorization', `Bearer ${userToken}`);
      expect(forbiddenRes.status).toBe(403);

      const forbiddenMeRes = await request(app)
        .get('/api/admin/auth/me')
        .set('Authorization', `Bearer ${userToken}`);
      expect(forbiddenMeRes.status).toBe(403);

      const adminAuth = await loginAdmin();
      expect(adminAuth.response.status).toBe(200);
      expect(adminAuth.response.body.data.admin).toEqual(
        expect.objectContaining({
          name: 'Super Admin',
          email: 'admin@example.com',
          role: 'admin',
        })
      );
      expect(adminAuth.response.body.data.user).toBeUndefined();

      const adminMeRes = await request(app)
        .get('/api/admin/auth/me')
        .set('Authorization', `Bearer ${adminAuth.token}`);
      expect(adminMeRes.status).toBe(200);
      expect(adminMeRes.body.data.admin.role).toBe('admin');
      expect(adminMeRes.body.data.user).toBeUndefined();
    });
  });

  describe('2. Vendor & Product CRUD + Image Validation', () => {
    test('Admin vendor CRUD + public vendor list/detail work with mocked Cloudinary upload', async () => {
      await seedAdminUser();
      const { token: adminToken } = await loginAdmin();

      // Create vendor
      const createRes = await request(app)
        .post('/api/admin/vendors')
        .set('Authorization', `Bearer ${adminToken}`)
        .field('firmName', 'Nizam Palace')
        .field('area', 'Jubilee Hills')
        .field('region', 'South Indian, North Indian')
        .field('offer', '15% OFF')
        .attach('image', SAMPLE_JPG_BUFFER, {
          filename: 'vendor.jpg',
          contentType: 'image/jpeg',
        });

      expect(createRes.status).toBe(201);
      const vendorId = createRes.body.data.vendor._id;
      expect(createRes.body.data.vendor.image).toMatch(/^https:\/\/res\.cloudinary\.com\//);
      expect(createRes.body.data.vendor.region).toEqual(['South Indian', 'North Indian']);

      // Public list keeps exact { vendors } key
      const listRes = await request(app).get('/api/vendors?search=Nizam&region=South');
      expect(listRes.status).toBe(200);
      expect(listRes.body.data.vendors).toHaveLength(1);

      // Get by id
      const detailRes = await request(app).get(`/api/vendors/${vendorId}`);
      expect(detailRes.status).toBe(200);
      expect(detailRes.body.data.vendor.firmName).toBe('Nizam Palace');

      // Update without re-uploading image
      const updateRes = await request(app)
        .put(`/api/admin/vendors/${vendorId}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .field('offer', '30% OFF');
      expect(updateRes.status).toBe(200);
      expect(updateRes.body.data.vendor.offer).toBe('30% OFF');

      // Delete vendor (no active orders -> 200)
      const delRes = await request(app)
        .delete(`/api/admin/vendors/${vendorId}`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(delRes.status).toBe(200);
      expect(delRes.body.data.deletedId).toBe(vendorId);
    });

    test('Admin product CRUD includes firmName & vendor object, supports availability toggle & delete', async () => {
      await seedAdminUser();
      const { token: adminToken } = await loginAdmin();
      const { vendorA } = await createVendorAndProducts();

      // Create product
      const createRes = await request(app)
        .post('/api/admin/products')
        .set('Authorization', `Bearer ${adminToken}`)
        .field('productName', 'Mutton Rogan Josh')
        .field('price', '380')
        .field('description', 'Slow-braised Kashmiri curry')
        .field('category', 'Main Course')
        .field('vendorId', String(vendorA._id))
        .field('isAvailable', 'true')
        .attach('image', SAMPLE_JPG_BUFFER, {
          filename: 'dish.jpg',
          contentType: 'image/jpeg',
        });

      expect(createRes.status).toBe(201);
      const productId = createRes.body.data.product._id;
      expect(createRes.body.data.product.firmName).toBe('Royal Biryani House');
      expect(createRes.body.data.product.vendor).toEqual({
        _id: String(vendorA._id),
        firmName: 'Royal Biryani House',
      });

      // Admin paginated list
      const adminListRes = await request(app)
        .get(`/api/admin/products?page=1&limit=10&vendorId=${vendorA._id}`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(adminListRes.status).toBe(200);
      expect(adminListRes.body.data.items.length).toBeGreaterThanOrEqual(4);
      expect(adminListRes.body.data.items[0].firmName).toBe('Royal Biryani House');
      expect(adminListRes.body.data.items[0].vendor.firmName).toBe('Royal Biryani House');

      // Public product list keeps exact { products } key
      const publicListRes = await request(app).get(
        `/api/products/${vendorA._id}?category=Main%20Course`
      );
      expect(publicListRes.status).toBe(200);
      expect(publicListRes.body.data.products).toHaveLength(1);

      // Update product
      const updateRes = await request(app)
        .put(`/api/admin/products/${productId}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .field('price', '395');
      expect(updateRes.status).toBe(200);
      expect(updateRes.body.data.product.price).toBe(395);

      // Toggle availability
      const availRes = await request(app)
        .patch(`/api/admin/products/${productId}/availability`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ isAvailable: false });
      expect(availRes.status).toBe(200);
      expect(availRes.body.data.product.isAvailable).toBe(false);

      // Delete product (not in active order -> 200)
      const delRes = await request(app)
        .delete(`/api/admin/products/${productId}`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(delRes.status).toBe(200);
    });

    test('Image validation rejects invalid file type and files over 2 MB with 400', async () => {
      await seedAdminUser();
      const { token: adminToken } = await loginAdmin();

      // Bad file type (text/plain)
      const badTypeRes = await request(app)
        .post('/api/admin/vendors')
        .set('Authorization', `Bearer ${adminToken}`)
        .field('firmName', 'Bad Type Cafe')
        .field('area', 'MG Road')
        .attach('image', Buffer.from('not an image'), {
          filename: 'malware.txt',
          contentType: 'text/plain',
        });
      expect(badTypeRes.status).toBe(400);
      expect(badTypeRes.body.success).toBe(false);

      // Oversized file (> 2 MB)
      const oversizedBuffer = Buffer.alloc(2 * 1024 * 1024 + 512, 0xaa);
      const tooBigRes = await request(app)
        .post('/api/admin/vendors')
        .set('Authorization', `Bearer ${adminToken}`)
        .field('firmName', 'Huge Image Cafe')
        .field('area', 'MG Road')
        .attach('image', oversizedBuffer, {
          filename: 'huge.jpg',
          contentType: 'image/jpeg',
        });
      expect(tooBigRes.status).toBe(400);
      expect(tooBigRes.body.message).toMatch(/2 MB/i);
    });
  });

  describe('3. Server-Side Order Pricing, Validation & Idempotency', () => {
    test('Tampered frontend price is ignored; server computes authoritative DB totals (<299 and >=299)', async () => {
      const { token } = await registerCustomer();
      const { vendorA, dishA1, dishA2 } = await createVendorAndProducts();

      // Subtotal = 200 (< 299 -> deliveryFee 40, gst 10, total 250)
      const resUnder = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${token}`)
        .send({
          restaurantId: String(vendorA._id),
          items: [{ productId: String(dishA1._id), quantity: 1, price: 1 }],
          subtotal: 1,
          deliveryFee: 0,
          gst: 0,
          totalAmount: 1,
          address: VALID_ADDRESS,
          paymentMethod: 'COD',
        });

      expect(resUnder.status).toBe(201);
      expect(resUnder.body.data.order.subtotal).toBe(200);
      expect(resUnder.body.data.order.deliveryFee).toBe(40);
      expect(resUnder.body.data.order.gst).toBe(10);
      expect(resUnder.body.data.order.totalAmount).toBe(250);
      expect(resUnder.body.data.order.status).toBe('Processing');
      expect(resUnder.body.data.order.paymentStatus).toBe('Pending');

      // Subtotal = 200 + 150 = 350 (>= 299 -> deliveryFee 0, gst 17.5, total 367.5)
      const resFreeDelivery = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${token}`)
        .send({
          restaurantId: String(vendorA._id),
          items: [
            { productId: String(dishA1._id), quantity: 1 },
            { productId: String(dishA2._id), quantity: 1 },
          ],
          address: VALID_ADDRESS,
          paymentMethod: 'COD',
        });

      expect(resFreeDelivery.status).toBe(201);
      expect(resFreeDelivery.body.data.order.subtotal).toBe(350);
      expect(resFreeDelivery.body.data.order.deliveryFee).toBe(0);
      expect(resFreeDelivery.body.data.order.gst).toBe(17.5);
      expect(resFreeDelivery.body.data.order.totalAmount).toBe(367.5);
    });

    test('Rejects unavailable products and products not belonging to restaurantId (400)', async () => {
      const { token } = await registerCustomer();
      const { vendorA, dishUnavailable, dishOtherVendor } =
        await createVendorAndProducts();

      const unavailRes = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${token}`)
        .send({
          restaurantId: String(vendorA._id),
          items: [{ productId: String(dishUnavailable._id), quantity: 1 }],
          address: VALID_ADDRESS,
          paymentMethod: 'COD',
        });
      expect(unavailRes.status).toBe(400);
      expect(unavailRes.body.message).toMatch(/unavailable/i);

      const wrongRestRes = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${token}`)
        .send({
          restaurantId: String(vendorA._id),
          items: [{ productId: String(dishOtherVendor._id), quantity: 1 }],
          address: VALID_ADDRESS,
          paymentMethod: 'COD',
        });
      expect(wrongRestRes.status).toBe(400);
      expect(wrongRestRes.body.message).toMatch(/does not belong/i);
    });

    test('Idempotency-Key returns the same existing order without creating duplicates', async () => {
      const { token } = await registerCustomer();
      const { vendorA, dishA1 } = await createVendorAndProducts();

      const payload = {
        restaurantId: String(vendorA._id),
        items: [{ productId: String(dishA1._id), quantity: 1 }],
        address: VALID_ADDRESS,
        paymentMethod: 'COD',
      };

      const first = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${token}`)
        .set('Idempotency-Key', 'idem-unique-100')
        .send(payload);
      expect(first.status).toBe(201);

      const second = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${token}`)
        .set('Idempotency-Key', 'idem-unique-100')
        .send(payload);
      expect(second.status).toBe(200);
      expect(second.body.data.order._id).toBe(first.body.data.order._id);

      const orderCount = await Order.countDocuments({});
      expect(orderCount).toBe(1);
    });
  });

  describe('4. Razorpay Verify, Retry, Webhook & Switch-to-COD', () => {
    test('Razorpay order creation, invalid signature (400), valid verify (200), and duplicate verify (409)', async () => {
      const { token } = await registerCustomer();
      const { vendorA, dishA1 } = await createVendorAndProducts();

      const createRes = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${token}`)
        .send({
          restaurantId: String(vendorA._id),
          items: [{ productId: String(dishA1._id), quantity: 2 }], // subtotal 400, gst 20, total 420 -> 42000 paise
          address: VALID_ADDRESS,
          paymentMethod: 'RAZORPAY',
        });

      expect(createRes.status).toBe(201);
      expect(createRes.body.data.razorpayOrder).toEqual({
        id: expect.stringMatching(/^order_mock_/),
        amount: 42000,
        currency: 'INR',
      });

      const orderId = createRes.body.data.order._id;
      const rzpOrderId = createRes.body.data.razorpayOrder.id;
      const rzpPaymentId = 'pay_mock_001';

      // Invalid signature -> 400
      const badVerify = await request(app)
        .post('/api/payment/verify')
        .set('Authorization', `Bearer ${token}`)
        .send({
          orderId,
          razorpay_order_id: rzpOrderId,
          razorpay_payment_id: rzpPaymentId,
          razorpay_signature: 'deadbeefinvalid',
        });
      expect(badVerify.status).toBe(400);

      // Valid signature -> 200 Paid
      const validSig = signRazorpayPayment(rzpOrderId, rzpPaymentId);
      const okVerify = await request(app)
        .post('/api/payment/verify')
        .set('Authorization', `Bearer ${token}`)
        .send({
          orderId,
          razorpay_order_id: rzpOrderId,
          razorpay_payment_id: rzpPaymentId,
          razorpay_signature: validSig,
        });
      expect(okVerify.status).toBe(200);
      expect(okVerify.body.data.order.paymentStatus).toBe('Paid');
      expect(okVerify.body.data.order.razorpayPaymentId).toBe(rzpPaymentId);
      expect(okVerify.body.data.order.paidAt).toBeTruthy();

      // Duplicate verify -> 409 (never mark Paid twice)
      const dupVerify = await request(app)
        .post('/api/payment/verify')
        .set('Authorization', `Bearer ${token}`)
        .send({
          orderId,
          razorpay_order_id: rzpOrderId,
          razorpay_payment_id: rzpPaymentId,
          razorpay_signature: validSig,
        });
      expect(dupVerify.status).toBe(409);
    });

    test('Webhook handles invalid sig (400), payment.failed, payment.captured, and idempotent replay', async () => {
      const { token } = await registerCustomer();
      const { vendorA, dishA1 } = await createVendorAndProducts();

      const createRes = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${token}`)
        .send({
          restaurantId: String(vendorA._id),
          items: [{ productId: String(dishA1._id), quantity: 1 }],
          address: VALID_ADDRESS,
          paymentMethod: 'RAZORPAY',
        });

      const orderId = createRes.body.data.order._id;
      const rzpOrderId = createRes.body.data.razorpayOrder.id;

      // 1. Invalid webhook signature -> 400
      const failBody = JSON.stringify({
        event: 'payment.failed',
        payload: { payment: { entity: { id: 'pay_f1', order_id: rzpOrderId } } },
      });
      const badWebhook = await request(app)
        .post('/api/payment/webhook')
        .set('Content-Type', 'application/json')
        .set('x-razorpay-signature', 'invalid_signature')
        .send(failBody);
      expect(badWebhook.status).toBe(400);

      // 2. Valid payment.failed -> paymentStatus becomes Failed
      const validFailSig = signRazorpayWebhook(failBody);
      const failWebhook = await request(app)
        .post('/api/payment/webhook')
        .set('Content-Type', 'application/json')
        .set('x-razorpay-signature', validFailSig)
        .send(failBody);
      expect(failWebhook.status).toBe(200);
      let dbOrder = await Order.findById(orderId);
      expect(dbOrder.paymentStatus).toBe('Failed');

      // 3. Valid payment.captured -> paymentStatus becomes Paid
      const capBody = JSON.stringify({
        event: 'payment.captured',
        payload: { payment: { entity: { id: 'pay_cap_01', order_id: rzpOrderId } } },
      });
      const validCapSig = signRazorpayWebhook(capBody);
      const capWebhook = await request(app)
        .post('/api/payment/webhook')
        .set('Content-Type', 'application/json')
        .set('x-razorpay-signature', validCapSig)
        .send(capBody);
      expect(capWebhook.status).toBe(200);
      dbOrder = await Order.findById(orderId);
      expect(dbOrder.paymentStatus).toBe('Paid');
      const firstPaidAt = dbOrder.paidAt.toISOString();

      // 4. Duplicate payment.captured webhook is idempotent (paidAt unchanged)
      const capReplay = await request(app)
        .post('/api/payment/webhook')
        .set('Content-Type', 'application/json')
        .set('x-razorpay-signature', validCapSig)
        .send(capBody);
      expect(capReplay.status).toBe(200);
      dbOrder = await Order.findById(orderId);
      expect(dbOrder.paidAt.toISOString()).toBe(firstPaidAt);

      // 5. Late payment.failed webhook does NOT downgrade an already Paid order
      await request(app)
        .post('/api/payment/webhook')
        .set('Content-Type', 'application/json')
        .set('x-razorpay-signature', validFailSig)
        .send(failBody);
      dbOrder = await Order.findById(orderId);
      expect(dbOrder.paymentStatus).toBe('Paid');
    });

    test('Payment retry updates razorpayOrderId; switch-to-COD works when Pending/Failed & Processing', async () => {
      const { token } = await registerCustomer();
      const { vendorA, dishA1 } = await createVendorAndProducts();

      const createRes = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${token}`)
        .send({
          restaurantId: String(vendorA._id),
          items: [{ productId: String(dishA1._id), quantity: 1 }],
          address: VALID_ADDRESS,
          paymentMethod: 'RAZORPAY',
        });

      const orderId = createRes.body.data.order._id;
      const originalRzpOrderId = createRes.body.data.razorpayOrder.id;

      // Retry creates a brand-new Razorpay order ID
      const retryRes = await request(app)
        .post('/api/payment/retry')
        .set('Authorization', `Bearer ${token}`)
        .send({ orderId });
      expect(retryRes.status).toBe(200);
      expect(retryRes.body.data.razorpayOrder.id).not.toBe(originalRzpOrderId);

      // Switch to COD while Processing & Pending
      const switchRes = await request(app)
        .patch(`/api/orders/${orderId}/payment-method`)
        .set('Authorization', `Bearer ${token}`)
        .send({ paymentMethod: 'COD' });
      expect(switchRes.status).toBe(200);
      expect(switchRes.body.data.order.paymentMethod).toBe('COD');
      expect(switchRes.body.data.order.paymentStatus).toBe('Pending');
      expect(switchRes.body.data.order.status).toBe('Processing');
    });
  });

  describe('5. Customer Cancel & Admin Order Lifecycle (Status, Mark-Paid, Refund, 409 Delete)', () => {
    test('Customer cancel succeeds only while Processing and rejects after Out for Delivery', async () => {
      await seedAdminUser();
      const { token: adminToken } = await loginAdmin();
      const { token: userToken } = await registerCustomer();
      const { vendorA, dishA1 } = await createVendorAndProducts();

      const order1Res = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${userToken}`)
        .send({
          restaurantId: String(vendorA._id),
          items: [{ productId: String(dishA1._id), quantity: 1 }],
          address: VALID_ADDRESS,
          paymentMethod: 'COD',
        });
      const order1Id = order1Res.body.data.order._id;

      // Cancel while Processing -> 200
      const cancelOk = await request(app)
        .patch(`/api/orders/${order1Id}/cancel`)
        .set('Authorization', `Bearer ${userToken}`);
      expect(cancelOk.status).toBe(200);
      expect(cancelOk.body.data.order.status).toBe('Cancelled');

      // Second order advanced to Out for Delivery -> cancel fails 400
      const order2Res = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${userToken}`)
        .send({
          restaurantId: String(vendorA._id),
          items: [{ productId: String(dishA1._id), quantity: 1 }],
          address: VALID_ADDRESS,
          paymentMethod: 'COD',
        });
      const order2Id = order2Res.body.data.order._id;

      await request(app)
        .patch(`/api/admin/orders/${order2Id}/status`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ status: 'Out for Delivery' });

      const cancelLate = await request(app)
        .patch(`/api/orders/${order2Id}/cancel`)
        .set('Authorization', `Bearer ${userToken}`);
      expect(cancelLate.status).toBe(400);
    });

    test('Admin status flow enforces valid transitions, mark-paid (200/400/409), and refund (200/400)', async () => {
      await seedAdminUser();
      const { token: adminToken } = await loginAdmin();
      const { token: userToken } = await registerCustomer();
      const { vendorA, dishA1 } = await createVendorAndProducts();

      const orderRes = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${userToken}`)
        .send({
          restaurantId: String(vendorA._id),
          items: [{ productId: String(dishA1._id), quantity: 1 }],
          address: VALID_ADDRESS,
          paymentMethod: 'COD',
        });
      const orderId = orderRes.body.data.order._id;

      // Invalid jump: Processing -> Delivered (400)
      const invalidJump = await request(app)
        .patch(`/api/admin/orders/${orderId}/status`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ status: 'Delivered' });
      expect(invalidJump.status).toBe(400);

      // Mark-paid while Processing -> 400
      const earlyPaid = await request(app)
        .patch(`/api/admin/orders/${orderId}/mark-paid`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(earlyPaid.status).toBe(400);

      // Valid flow: Processing -> Out for Delivery -> Delivered
      const step1 = await request(app)
        .patch(`/api/admin/orders/${orderId}/status`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ status: 'Out for Delivery' });
      expect(step1.status).toBe(200);

      const step2 = await request(app)
        .patch(`/api/admin/orders/${orderId}/status`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ status: 'Delivered' });
      expect(step2.status).toBe(200);

      // Delivered -> Cancelled is invalid (400)
      const cancelAfterDelivered = await request(app)
        .patch(`/api/admin/orders/${orderId}/status`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ status: 'Cancelled' });
      expect(cancelAfterDelivered.status).toBe(400);

      // Refund before Paid -> 400
      const refundUnpaid = await request(app)
        .patch(`/api/admin/orders/${orderId}/refund`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ reason: 'Not yet paid' });
      expect(refundUnpaid.status).toBe(400);

      // Mark-paid on COD + Delivered -> 200
      const markPaidOk = await request(app)
        .patch(`/api/admin/orders/${orderId}/mark-paid`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(markPaidOk.status).toBe(200);
      expect(markPaidOk.body.data.order.paymentStatus).toBe('Paid');
      expect(markPaidOk.body.data.order.paidAt).toBeTruthy();

      // Mark-paid again on already Paid -> 409
      const markPaidDup = await request(app)
        .patch(`/api/admin/orders/${orderId}/mark-paid`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(markPaidDup.status).toBe(409);

      // Refund without reason -> 400
      const refundNoReason = await request(app)
        .patch(`/api/admin/orders/${orderId}/refund`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ reason: '' });
      expect(refundNoReason.status).toBe(400);

      // Refund on Paid order with reason -> 200
      const refundOk = await request(app)
        .patch(`/api/admin/orders/${orderId}/refund`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ reason: 'Damaged packaging on delivery' });
      expect(refundOk.status).toBe(200);
      expect(refundOk.body.data.order.paymentStatus).toBe('Refunded');
      expect(refundOk.body.data.order.refundReason).toBe(
        'Damaged packaging on delivery'
      );

      // Refund again on already Refunded -> 400
      const refundAgain = await request(app)
        .patch(`/api/admin/orders/${orderId}/refund`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ reason: 'Duplicate refund attempt' });
      expect(refundAgain.status).toBe(400);

      // Mark-paid on RAZORPAY order -> 400
      const rzpRes = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${userToken}`)
        .send({
          restaurantId: String(vendorA._id),
          items: [{ productId: String(dishA1._id), quantity: 1 }],
          address: VALID_ADDRESS,
          paymentMethod: 'RAZORPAY',
        });
      const rzpOrderId = rzpRes.body.data.order._id;
      const markPaidRzp = await request(app)
        .patch(`/api/admin/orders/${rzpOrderId}/mark-paid`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(markPaidRzp.status).toBe(400);
    });

    test('Deleting product or vendor in an active order returns 409 Conflict', async () => {
      await seedAdminUser();
      const { token: adminToken } = await loginAdmin();
      const { token: userToken } = await registerCustomer();
      const { vendorA, dishA1 } = await createVendorAndProducts();

      await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${userToken}`)
        .send({
          restaurantId: String(vendorA._id),
          items: [{ productId: String(dishA1._id), quantity: 1 }],
          address: VALID_ADDRESS,
          paymentMethod: 'COD',
        });

      const delProductRes = await request(app)
        .delete(`/api/admin/products/${dishA1._id}`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(delProductRes.status).toBe(409);

      const delVendorRes = await request(app)
        .delete(`/api/admin/vendors/${vendorA._id}`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(delVendorRes.status).toBe(409);
    });
  });

  describe('6. Admin Dashboard Stats, Payments Ledger & Users', () => {
    test('Dashboard counts ONLY Paid orders in totalRevenue; payments totals & users ordersCount are accurate', async () => {
      await seedAdminUser();
      const { token: adminToken } = await loginAdmin();
      const { token: userToken, user } = await registerCustomer(
        'Sneha Buyer',
        'sneha@example.com',
        'Password@123'
      );
      const { vendorA, dishA1, dishA2 } = await createVendorAndProducts();

      // Order 1: COD Pending (subtotal 200, del 40, gst 10 -> total 250)
      await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${userToken}`)
        .send({
          restaurantId: String(vendorA._id),
          items: [{ productId: String(dishA1._id), quantity: 1 }],
          address: VALID_ADDRESS,
          paymentMethod: 'COD',
        });

      // Order 2: RAZORPAY Paid (subtotal 350, del 0, gst 17.5 -> total 367.5)
      const rzpPaidRes = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${userToken}`)
        .send({
          restaurantId: String(vendorA._id),
          items: [
            { productId: String(dishA1._id), quantity: 1 },
            { productId: String(dishA2._id), quantity: 1 },
          ],
          address: VALID_ADDRESS,
          paymentMethod: 'RAZORPAY',
        });
      const paidSig = signRazorpayPayment(
        rzpPaidRes.body.data.razorpayOrder.id,
        'pay_stats_001'
      );
      await request(app)
        .post('/api/payment/verify')
        .set('Authorization', `Bearer ${userToken}`)
        .send({
          orderId: rzpPaidRes.body.data.order._id,
          razorpay_order_id: rzpPaidRes.body.data.razorpayOrder.id,
          razorpay_payment_id: 'pay_stats_001',
          razorpay_signature: paidSig,
        });

      // Order 3: COD Delivered -> Paid -> Refunded (subtotal 200 -> total 250)
      const codRefundRes = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${userToken}`)
        .send({
          restaurantId: String(vendorA._id),
          items: [{ productId: String(dishA1._id), quantity: 1 }],
          address: VALID_ADDRESS,
          paymentMethod: 'COD',
        });
      const codRefundId = codRefundRes.body.data.order._id;
      await request(app)
        .patch(`/api/admin/orders/${codRefundId}/status`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ status: 'Out for Delivery' });
      await request(app)
        .patch(`/api/admin/orders/${codRefundId}/status`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ status: 'Delivered' });
      await request(app)
        .patch(`/api/admin/orders/${codRefundId}/mark-paid`)
        .set('Authorization', `Bearer ${adminToken}`);
      await request(app)
        .patch(`/api/admin/orders/${codRefundId}/refund`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ reason: 'Cold food refund' });

      // Dashboard stats check
      const statsRes = await request(app)
        .get('/api/admin/dashboard/stats?days=7')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(statsRes.status).toBe(200);
      const stats = statsRes.body.data;
      expect(stats.totalOrders).toBe(3);
      expect(stats.activeOrders).toBe(2);
      expect(stats.totalRevenue).toBe(367.5); // ONLY Paid order (excludes Pending 250 & Refunded 250)
      expect(stats.pendingCodAmount).toBe(250);
      expect(stats.refundedAmount).toBe(250);
      expect(stats.paymentMethodSplit).toEqual({ COD: 2, RAZORPAY: 1 });
      expect(stats.ordersByDay).toHaveLength(7);
      expect(stats.topItems[0].productName).toBe('Chicken Dum Biryani');
      expect(stats.topItems[0].quantitySold).toBe(3);

      // Payments ledger check
      const paymentsRes = await request(app)
        .get('/api/admin/payments?page=1&limit=10')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(paymentsRes.status).toBe(200);
      expect(paymentsRes.body.data.items).toHaveLength(3);
      expect(paymentsRes.body.data.totals).toEqual({
        collected: 367.5,
        pendingCod: 250,
        refunded: 250,
      });

      // Users list check (includes ordersCount, never exposes passwordHash)
      const usersRes = await request(app)
        .get('/api/admin/users?page=1&limit=10&search=Sneha')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(usersRes.status).toBe(200);
      expect(usersRes.body.data.items).toHaveLength(1);
      expect(usersRes.body.data.items[0]).toEqual(
        expect.objectContaining({
          _id: user.id,
          username: 'Sneha Buyer',
          email: 'sneha@example.com',
          role: 'user',
          ordersCount: 3,
        })
      );
      expect(usersRes.body.data.items[0].passwordHash).toBeUndefined();
    });
  });
});
