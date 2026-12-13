const http = require('http');
const bcrypt = require('bcryptjs');
const request = require('supertest');
const { io: ioClient } = require('socket.io-client');

const { connectTestDB, clearTestDB, closeTestDB } = require('./setup');

jest.mock('../src/config/cloudinary', () => ({
  cloudinary: {},
  isCloudinaryConfigured: jest.fn(() => true),
  uploadBufferToCloudinary: jest.fn(
    async (_buffer, folder) =>
      `https://res.cloudinary.com/test-cloud/image/upload/v1/${folder}/rt_mock.jpg`
  ),
  deleteCloudinaryImage: jest.fn(async () => true),
}));

jest.mock('../src/config/razorpay', () => ({
  isRazorpayConfigured: jest.fn(() => true),
  getRazorpayInstance: jest.fn(() => ({
    orders: {
      create: jest.fn(async ({ amount, currency }) => ({
        id: `order_rt_${Date.now()}`,
        amount,
        currency: currency || 'INR',
      })),
    },
  })),
}));

const app = require('../src/app');
const {
  initRealtime,
  closeRealtime,
  resetStatsDebounce,
} = require('../src/realtime');
const { User } = require('../src/models/User');
const { Vendor } = require('../src/models/Vendor');
const { Product } = require('../src/models/Product');

const VALID_ADDRESS = {
  name: 'Realtime User',
  phone: '9876543210',
  line1: '55 MG Road',
  city: 'Bengaluru',
  pincode: '560001',
};

let httpServer;
let baseUrl;
let activeClients = [];

function createClient(options = {}) {
  const socket = ioClient(baseUrl, {
    path: '/socket.io',
    transports: ['websocket'],
    reconnection: false,
    forceNew: true,
    timeout: 5000,
    ...options,
  });
  activeClients.push(socket);
  return socket;
}

function waitForConnect(socket) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error('Timed out waiting for socket connect')),
      5000
    );
    socket.once('connect', () => {
      clearTimeout(timer);
      resolve(socket);
    });
    socket.once('connect_error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

function waitForConnectError(socket) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error('Timed out waiting for connect_error')),
      5000
    );
    socket.once('connect', () => {
      clearTimeout(timer);
      reject(new Error('Expected connection to be rejected, but it succeeded'));
    });
    socket.once('connect_error', (err) => {
      clearTimeout(timer);
      resolve(err);
    });
  });
}

function waitForEvent(socket, eventName, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`Timed out waiting for event "${eventName}"`)),
      timeoutMs
    );
    socket.once(eventName, (payload) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function seedAdmin(email = 'rt.admin@example.com', password = 'AdminStrong@999') {
  const passwordHash = await bcrypt.hash(password, 10);
  const user = await User.create({
    username: 'RT Admin',
    email,
    passwordHash,
    role: 'admin',
  });
  const loginRes = await request(app)
    .post('/api/admin/auth/login')
    .send({ email, password });
  return { user, token: loginRes.body.data.token };
}

async function seedCustomer(email, password = 'CustomerStrong@999', username = 'RT Customer') {
  const passwordHash = await bcrypt.hash(password, 10);
  const user = await User.create({
    username,
    email,
    passwordHash,
    role: 'user',
  });
  const loginRes = await request(app)
    .post('/api/auth/login')
    .send({ email, password });
  return { user, token: loginRes.body.data.token };
}

async function disconnectAllClients() {
  for (const client of activeClients) {
    try {
      client.removeAllListeners();
      client.disconnect();
    } catch (_e) {
      // ignore cleanup errors
    }
  }
  activeClients = [];
  // Allow server disconnect handlers to decrement IP counters
  await sleep(60);
}

beforeAll(async () => {
  await connectTestDB();
  httpServer = http.createServer(app);
  initRealtime(httpServer);
  await new Promise((resolve) => {
    httpServer.listen(0, '127.0.0.1', resolve);
  });
  const { port } = httpServer.address();
  baseUrl = `http://127.0.0.1:${port}`;
}, 120000);

beforeEach(async () => {
  await disconnectAllClients();
  resetStatsDebounce();
  await clearTestDB();
});

afterAll(async () => {
  await disconnectAllClients();
  await closeRealtime();
  await new Promise((resolve) => httpServer.close(resolve));
  await closeTestDB();
});

describe('Part C — Realtime Socket.IO (Auth, Rooms, Events, Caps & Debounce)', () => {
  test('Bad token is rejected on connect and for admin room', async () => {
    const badAdminSocket = createClient({
      auth: { token: 'invalid.jwt.token', room: 'admin' },
      extraHeaders: { 'x-forwarded-for': '198.51.100.1' },
    });
    const err = await waitForConnectError(badAdminSocket);
    expect(err.message).toMatch(/unauthorized/i);

    const anonAdminSocket = createClient({
      auth: { room: 'admin' },
      extraHeaders: { 'x-forwarded-for': '198.51.100.2' },
    });
    const anonErr = await waitForConnectError(anonAdminSocket);
    expect(anonErr.message).toMatch(/unauthorized/i);
  });

  test('Customer token cannot join admin room or another user room (handshake or client event)', async () => {
    const customerA = await seedCustomer('cust.a@example.com');
    const customerB = await seedCustomer('cust.b@example.com');

    // Handshake requesting admin room with customer token -> rejected
    const custAdminSocket = createClient({
      auth: { token: customerA.token, room: 'admin' },
      extraHeaders: { 'x-forwarded-for': '198.51.100.10' },
    });
    const adminErr = await waitForConnectError(custAdminSocket);
    expect(adminErr.message).toMatch(/forbidden|admin/i);

    // Handshake requesting another user's room -> rejected
    const custOtherSocket = createClient({
      auth: { token: customerA.token, room: `user:${customerB.user._id}` },
      extraHeaders: { 'x-forwarded-for': '198.51.100.11' },
    });
    const otherErr = await waitForConnectError(custOtherSocket);
    expect(otherErr.message).toMatch(/forbidden/i);

    // Connected customer trying to emit 'join' to admin/other user is ignored and never receives admin events
    const connectedCustA = await waitForConnect(
      createClient({
        auth: { token: customerA.token },
        extraHeaders: { 'x-forwarded-for': '198.51.100.12' },
      })
    );

    const receivedAdminEvents = [];
    connectedCustA.on('order:new', (p) => receivedAdminEvents.push(p));
    connectedCustA.on('stats:changed', (p) => receivedAdminEvents.push(p));

    // Attempt malicious room join events from client
    connectedCustA.emit('join', 'admin');
    connectedCustA.emit('join', `user:${customerB.user._id}`);

    // Trigger an order creation as Customer B (emits order:new + stats:changed to admin)
    const vendor = await Vendor.create({
      firmName: 'Test Kitchen',
      area: 'Indiranagar',
      region: ['South Indian'],
      image: 'https://res.cloudinary.com/test-cloud/image/upload/v1/vendors/v1.jpg',
    });
    const product = await Product.create({
      productName: 'Idli Vada',
      price: 80,
      category: 'Veg',
      vendorId: vendor._id,
      isAvailable: true,
      image: 'https://res.cloudinary.com/test-cloud/image/upload/v1/products/p1.jpg',
    });

    const orderRes = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${customerB.token}`)
      .send({
        restaurantId: String(vendor._id),
        items: [{ productId: String(product._id), quantity: 1 }],
        address: VALID_ADDRESS,
        paymentMethod: 'COD',
      });
    expect(orderRes.status).toBe(201);

    await sleep(200);
    expect(receivedAdminEvents).toHaveLength(0);
  });

  test('Admin product update emits ID-only catalog:changed to public catalog listeners', async () => {
    const admin = await seedAdmin();
    const vendor = await Vendor.create({
      firmName: 'Spice Garden',
      area: 'Koramangala',
      region: ['North Indian'],
      image: 'https://res.cloudinary.com/test-cloud/image/upload/v1/vendors/sg.jpg',
    });
    const product = await Product.create({
      productName: 'Butter Naan',
      price: 60,
      description: 'Soft tandoori naan',
      category: 'Veg',
      vendorId: vendor._id,
      isAvailable: true,
      image: 'https://res.cloudinary.com/test-cloud/image/upload/v1/products/naan.jpg',
    });

    // Anonymous public catalog client (no token)
    const publicSocket = await waitForConnect(
      createClient({
        extraHeaders: { 'x-forwarded-for': '198.51.100.20' },
      })
    );

    const eventPromise = waitForEvent(publicSocket, 'catalog:changed');

    const updateRes = await request(app)
      .put(`/api/admin/products/${product._id}`)
      .set('Authorization', `Bearer ${admin.token}`)
      .field('price', '75');
    expect(updateRes.status).toBe(200);

    const payload = await eventPromise;
    expect(payload.entity).toBe('product');
    expect(payload.action).toBe('updated');
    expect(payload.id).toBe(String(product._id));
    expect(payload.vendorId).toBe(String(vendor._id));
    expect(typeof payload.ts).toBe('number');
    // Must carry IDs only (never full document fields)
    expect(payload.productName).toBeUndefined();
    expect(payload.price).toBeUndefined();
  });

  test('order:updated reaches the owning user and admin only (never another user)', async () => {
    const admin = await seedAdmin();
    const userA = await seedCustomer('owner.a@example.com');
    const userB = await seedCustomer('other.b@example.com');

    const vendor = await Vendor.create({
      firmName: 'Biryani Hub',
      area: 'HSR Layout',
      region: ['Hyderabadi'],
      image: 'https://res.cloudinary.com/test-cloud/image/upload/v1/vendors/bh.jpg',
    });
    const product = await Product.create({
      productName: 'Chicken Biryani',
      price: 250,
      category: 'Biryani',
      vendorId: vendor._id,
      isAvailable: true,
      image: 'https://res.cloudinary.com/test-cloud/image/upload/v1/products/cb.jpg',
    });

    const createOrderRes = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({
        restaurantId: String(vendor._id),
        items: [{ productId: String(product._id), quantity: 1 }],
        address: VALID_ADDRESS,
        paymentMethod: 'COD',
      });
    expect(createOrderRes.status).toBe(201);
    const orderId = createOrderRes.body.data.order._id;

    const socketA = await waitForConnect(
      createClient({
        auth: { token: userA.token },
        extraHeaders: { 'x-forwarded-for': '198.51.100.31' },
      })
    );
    const socketB = await waitForConnect(
      createClient({
        auth: { token: userB.token },
        extraHeaders: { 'x-forwarded-for': '198.51.100.32' },
      })
    );
    const adminSocket = await waitForConnect(
      createClient({
        auth: { token: admin.token },
        extraHeaders: { 'x-forwarded-for': '198.51.100.33' },
      })
    );

    const userBEvents = [];
    socketB.on('order:updated', (p) => userBEvents.push(p));

    const userAEventPromise = waitForEvent(socketA, 'order:updated');
    const adminEventPromise = waitForEvent(adminSocket, 'order:updated');

    const patchRes = await request(app)
      .patch(`/api/admin/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ status: 'Out for Delivery' });
    expect(patchRes.status).toBe(200);

    const [eventForA, eventForAdmin] = await Promise.all([
      userAEventPromise,
      adminEventPromise,
    ]);

    expect(eventForA.orderId).toBe(orderId);
    expect(eventForA.status).toBe('Out for Delivery');
    expect(eventForA.paymentStatus).toBe('Pending');
    expect(typeof eventForA.ts).toBe('number');
    expect(eventForA.items).toBeUndefined();

    expect(eventForAdmin.orderId).toBe(orderId);
    expect(eventForAdmin.status).toBe('Out for Delivery');

    await sleep(200);
    expect(userBEvents).toHaveLength(0);
  });

  test('Per-IP connection cap enforces max 3 sockets per IP and frees slot on disconnect', async () => {
    const ipA = '203.0.113.77';
    const ipB = '203.0.113.88';

    const s1 = await waitForConnect(
      createClient({ extraHeaders: { 'x-forwarded-for': ipA } })
    );
    const s2 = await waitForConnect(
      createClient({ extraHeaders: { 'x-forwarded-for': ipA } })
    );
    const s3 = await waitForConnect(
      createClient({ extraHeaders: { 'x-forwarded-for': ipA } })
    );
    expect(s1.connected && s2.connected && s3.connected).toBe(true);

    // 4th socket from the same IP must be rejected
    const s4 = createClient({ extraHeaders: { 'x-forwarded-for': ipA } });
    const capErr = await waitForConnectError(s4);
    expect(capErr.message).toMatch(/too many connections/i);

    // Different IP is unaffected
    const otherIpSocket = await waitForConnect(
      createClient({ extraHeaders: { 'x-forwarded-for': ipB } })
    );
    expect(otherIpSocket.connected).toBe(true);

    // Disconnecting one socket frees a slot for ipA
    s1.disconnect();
    await sleep(80);
    const s5 = await waitForConnect(
      createClient({ extraHeaders: { 'x-forwarded-for': ipA } })
    );
    expect(s5.connected).toBe(true);
  });

  test('stats:changed is server-debounced to at most 1 emit per 5 seconds', async () => {
    const admin = await seedAdmin();
    const customer = await seedCustomer('burst.user@example.com');

    const vendor = await Vendor.create({
      firmName: 'Burst Cafe',
      area: 'Whitefield',
      region: ['Fast Food'],
      image: 'https://res.cloudinary.com/test-cloud/image/upload/v1/vendors/bc.jpg',
    });
    const product = await Product.create({
      productName: 'Cold Coffee',
      price: 120,
      category: 'Beverages',
      vendorId: vendor._id,
      isAvailable: true,
      image: 'https://res.cloudinary.com/test-cloud/image/upload/v1/products/cc.jpg',
    });

    const adminSocket = await waitForConnect(
      createClient({
        auth: { token: admin.token },
        extraHeaders: { 'x-forwarded-for': '198.51.100.50' },
      })
    );

    const statsEvents = [];
    const orderNewEvents = [];
    adminSocket.on('stats:changed', (p) => statsEvents.push(p));
    adminSocket.on('order:new', (p) => orderNewEvents.push(p));

    // Create 3 orders rapidly within < 1 second
    for (let i = 0; i < 3; i += 1) {
      const res = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${customer.token}`)
        .send({
          restaurantId: String(vendor._id),
          items: [{ productId: String(product._id), quantity: 1 }],
          address: VALID_ADDRESS,
          paymentMethod: 'COD',
        });
      expect(res.status).toBe(201);
    }

    await sleep(350);
    // All 3 order:new events arrive, while stats:changed is debounced to 1 within the 5s window
    expect(orderNewEvents).toHaveLength(3);
    expect(statsEvents).toHaveLength(1);
    expect(typeof statsEvents[0].ts).toBe('number');
  });
});
