const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const request = require('supertest');

const { connectTestDB, clearTestDB, closeTestDB } = require('./setup');

const mockUploadToCloudinary = jest.fn(async (_buffer, folder) => {
  return `https://res.cloudinary.com/test-cloud/image/upload/v1/${folder}/mock_sec.jpg`;
});

jest.mock('../src/config/cloudinary', () => ({
  cloudinary: {},
  isCloudinaryConfigured: jest.fn(() => true),
  uploadBufferToCloudinary: mockUploadToCloudinary,
  deleteCloudinaryImage: jest.fn(async () => true),
}));

jest.mock('../src/config/razorpay', () => ({
  isRazorpayConfigured: jest.fn(() => true),
  getRazorpayInstance: jest.fn(() => ({
    orders: {
      create: jest.fn(async ({ amount, currency }) => ({
        id: `order_sec_${Date.now()}`,
        amount,
        currency: currency || 'INR',
      })),
    },
  })),
}));

const app = require('../src/app');
const { validateJwtSecret } = require('../src/config/env');
const { resetRateLimiters } = require('../src/middleware/rateLimiter');
const { User } = require('../src/models/User');
const { Vendor } = require('../src/models/Vendor');
const { Product } = require('../src/models/Product');
const { LoginLockout } = require('../src/models/LoginLockout');

const VALID_PNG_BUFFER = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);
const VALID_WEBP_BUFFER = Buffer.from([
  0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
]);

const VALID_ADDRESS = {
  name: 'Security Tester',
  phone: '9876543210',
  line1: '101 Brigade Road',
  city: 'Bengaluru',
  pincode: '560001',
};

async function seedAdmin(email = 'sec.admin@example.com', password = 'AdminStrong@999') {
  const passwordHash = await bcrypt.hash(password, 10);
  return User.create({
    username: 'Sec Admin',
    email,
    passwordHash,
    role: 'admin',
  });
}

async function seedCustomer(
  email = 'sec.user@example.com',
  password = 'CustomerStrong@999'
) {
  const passwordHash = await bcrypt.hash(password, 10);
  return User.create({
    username: 'Sec Customer',
    email,
    passwordHash,
    role: 'user',
  });
}

beforeAll(async () => {
  await connectTestDB();
}, 120000);

beforeEach(async () => {
  delete process.env.ENABLE_RATE_LIMIT_IN_TEST;
  delete process.env.TURNSTILE_SECRET;
  mockUploadToCloudinary.mockClear();
  await clearTestDB();
});

afterEach(async () => {
  delete process.env.ENABLE_RATE_LIMIT_IN_TEST;
  delete process.env.TURNSTILE_SECRET;
  await resetRateLimiters();
});

afterAll(async () => {
  await closeTestDB();
});

describe('Part B — Security, Rate Limits, Lockout, Text Search & Token Lifetimes', () => {
  test('Word-level MongoDB text search matches inner words on products and vendors', async () => {
    const vendor = await Vendor.create({
      firmName: 'Royal Nizam Palace',
      area: 'Jubilee Hills',
      region: ['Hyderabadi', 'South Indian'],
      offer: '10% OFF',
      image: 'https://res.cloudinary.com/test-cloud/image/upload/v1/vendors/v1.jpg',
    });

    await Product.create({
      productName: 'Hyderabadi Chicken Biryani',
      price: 290,
      description: 'Slow cooked saffron basmati rice',
      category: 'Biryani',
      vendorId: vendor._id,
      isAvailable: true,
      image: 'https://res.cloudinary.com/test-cloud/image/upload/v1/products/p1.jpg',
    });

    const prodRes = await request(app).get(
      `/api/products/${vendor._id}?search=biryani`
    );
    expect(prodRes.status).toBe(200);
    expect(prodRes.body.data.products).toHaveLength(1);
    expect(prodRes.body.data.products[0].productName).toBe(
      'Hyderabadi Chicken Biryani'
    );

    const vendorRes = await request(app).get('/api/vendors?search=Palace');
    expect(vendorRes.status).toBe(200);
    expect(vendorRes.body.data.vendors).toHaveLength(1);
    expect(vendorRes.body.data.vendors[0].firmName).toBe('Royal Nizam Palace');
  });

  test('Register rate limit enforces 5/hour per IP with 429 and Retry-After', async () => {
    process.env.ENABLE_RATE_LIMIT_IN_TEST = 'true';

    for (let i = 1; i <= 5; i += 1) {
      const res = await request(app).post('/api/auth/register').send({
        username: `User ${i}`,
        email: `rateuser${i}@example.com`,
        password: 'StrongPassword@99',
      });
      expect(res.status).toBe(201);
    }

    const blocked = await request(app).post('/api/auth/register').send({
      username: 'User 6',
      email: 'rateuser6@example.com',
      password: 'StrongPassword@99',
    });
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
  });

  test('Login rate limit enforces 10 per 15 min per IP with 429 and Retry-After', async () => {
    process.env.ENABLE_RATE_LIMIT_IN_TEST = 'true';

    for (let i = 1; i <= 10; i += 1) {
      const res = await request(app).post('/api/auth/login').send({
        email: `nonexistent${i}@example.com`,
        password: 'WrongPassword@99',
      });
      expect(res.status).toBe(401);
    }

    const blocked = await request(app).post('/api/auth/login').send({
      email: 'nonexistent11@example.com',
      password: 'WrongPassword@99',
    });
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
  });

  test('Email+IP lockout locks after 5 failed attempts with 429 message, isolates other IPs, and keeps TTL index', async () => {
    await seedCustomer('lockme@example.com', 'ValidSecret@999');

    const attackerIp = '198.51.100.10';
    const userIp = '203.0.113.42';

    // 5 failed attempts from attackerIp
    for (let i = 1; i <= 5; i += 1) {
      const failRes = await request(app)
        .post('/api/auth/login')
        .set('X-Forwarded-For', attackerIp)
        .send({
          email: 'lockme@example.com',
          password: 'WrongPassword@1',
        });
      expect(failRes.status).toBe(401);
      expect(failRes.body.message).toBe('Invalid email or password');
    }

    // 6th attempt from attackerIp -> 429 + Retry-After + clear lockout message (even with correct password)
    const lockedRes = await request(app)
      .post('/api/auth/login')
      .set('X-Forwarded-For', attackerIp)
      .send({
        email: 'lockme@example.com',
        password: 'ValidSecret@999',
      });
    expect(lockedRes.status).toBe(429);
    expect(Number(lockedRes.headers['retry-after'])).toBeGreaterThan(0);
    expect(lockedRes.body.message).toBe(
      'Too many failed attempts. Please try again in 15 minutes.'
    );

    // Real user on a different network (userIp) is NOT locked out and can log in normally
    const realUserRes = await request(app)
      .post('/api/auth/login')
      .set('X-Forwarded-For', userIp)
      .send({
        email: 'lockme@example.com',
        password: 'ValidSecret@999',
      });
    expect(realUserRes.status).toBe(200);
    expect(realUserRes.body.data.token).toBeTruthy();

    // Non-existing email locked from attackerIp returns the exact same 429 message (no email leak)
    for (let i = 1; i <= 5; i += 1) {
      const failGhost = await request(app)
        .post('/api/auth/login')
        .set('X-Forwarded-For', attackerIp)
        .send({
          email: 'ghost.nonexistent@example.com',
          password: 'WrongPassword@1',
        });
      expect(failGhost.status).toBe(401);
    }
    const lockedGhost = await request(app)
      .post('/api/auth/login')
      .set('X-Forwarded-For', attackerIp)
      .send({
        email: 'ghost.nonexistent@example.com',
        password: 'WrongPassword@1',
      });
    expect(lockedGhost.status).toBe(429);
    expect(Number(lockedGhost.headers['retry-after'])).toBeGreaterThan(0);
    expect(lockedGhost.body.message).toBe(
      'Too many failed attempts. Please try again in 15 minutes.'
    );

    // Confirm LoginLockout TTL index and unique keyHash index exist
    const lockoutIndexes = await LoginLockout.collection.indexes();
    const hasTtl = lockoutIndexes.some(
      (idx) => idx.key && idx.key.expiresAt === 1 && idx.expireAfterSeconds === 0
    );
    const hasUniqueKeyHash = lockoutIndexes.some(
      (idx) => idx.key && idx.key.keyHash === 1 && idx.unique === true
    );
    expect(hasTtl).toBe(true);
    expect(hasUniqueKeyHash).toBe(true);
  });

  test('Order rate limit enforces 10/hour per user with 429 and Retry-After', async () => {
    const reg = await request(app).post('/api/auth/register').send({
      username: 'Order Spammer',
      email: 'orderspam@example.com',
      password: 'StrongPassword@99',
    });
    const token = reg.body.data.token;

    const vendor = await Vendor.create({
      firmName: 'Fast Bites',
      area: 'Indiranagar',
      region: ['Fast Food'],
      image: 'https://res.cloudinary.com/test-cloud/image/upload/v1/vendors/fb.jpg',
    });
    const dish = await Product.create({
      productName: 'Masala Dosa',
      price: 100,
      description: 'Crispy dosa',
      category: 'Veg',
      vendorId: vendor._id,
      isAvailable: true,
      image: 'https://res.cloudinary.com/test-cloud/image/upload/v1/products/dosa.jpg',
    });

    process.env.ENABLE_RATE_LIMIT_IN_TEST = 'true';

    for (let i = 1; i <= 10; i += 1) {
      const res = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${token}`)
        .send({
          restaurantId: String(vendor._id),
          items: [{ productId: String(dish._id), quantity: 1 }],
          address: VALID_ADDRESS,
          paymentMethod: 'COD',
        });
      expect(res.status).toBe(201);
    }

    const blocked = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${token}`)
      .send({
        restaurantId: String(vendor._id),
        items: [{ productId: String(dish._id), quantity: 1 }],
        address: VALID_ADDRESS,
        paymentMethod: 'COD',
      });
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
  });

  test('Registration blocks honeypot hp, fast formTs (<2s), short/common passwords, and disposable emails; normalizes email', async () => {
    // Honeypot filled -> 400
    const hpRes = await request(app).post('/api/auth/register').send({
      username: 'Bot User',
      email: 'bot@example.com',
      password: 'StrongPassword@99',
      hp: 'http://spam.example',
    });
    expect(hpRes.status).toBe(400);

    // Submitted too fast (< 2s) -> 400
    const fastRes = await request(app).post('/api/auth/register').send({
      username: 'Fast Bot',
      email: 'fastbot@example.com',
      password: 'StrongPassword@99',
      formTs: Date.now() - 300,
    });
    expect(fastRes.status).toBe(400);

    // Password < 8 chars -> 400
    const shortPwRes = await request(app).post('/api/auth/register').send({
      username: 'Short Pw',
      email: 'shortpw@example.com',
      password: 'Ab1@567',
    });
    expect(shortPwRes.status).toBe(400);

    // Common password -> 400
    const commonPwRes = await request(app).post('/api/auth/register').send({
      username: 'Common Pw',
      email: 'commonpw@example.com',
      password: 'password123',
    });
    expect(commonPwRes.status).toBe(400);

    // Disposable email -> 400
    const disposableRes = await request(app).post('/api/auth/register').send({
      username: 'Temp Email',
      email: 'throwaway@mailinator.com',
      password: 'StrongPassword@99',
    });
    expect(disposableRes.status).toBe(400);

    // Valid registration with slow formTs (>= 2s), empty hp, and mixed-case email -> 201 + normalized email
    const validRes = await request(app).post('/api/auth/register').send({
      username: 'Normal User',
      email: '  MixedCase.User@Example.COM  ',
      password: 'StrongPassword@99',
      hp: '',
      formTs: Date.now() - 3500,
    });
    expect(validRes.status).toBe(201);
    expect(validRes.body.data.user.email).toBe('mixedcase.user@example.com');
  });

  test('Admin login returns generic 401 for non-admin accounts and wrong credentials (no 403 leak)', async () => {
    await seedCustomer('regular@example.com', 'CustomerSecret@99');

    // Valid customer credentials on admin login -> 401 generic (NOT 403)
    const nonAdminRes = await request(app).post('/api/admin/auth/login').send({
      email: 'regular@example.com',
      password: 'CustomerSecret@99',
    });
    expect(nonAdminRes.status).toBe(401);
    expect(nonAdminRes.body.message).toBe('Invalid email or password');

    // Unknown email -> exact same 401 generic
    const unknownRes = await request(app).post('/api/admin/auth/login').send({
      email: 'nobody@example.com',
      password: 'CustomerSecret@99',
    });
    expect(unknownRes.status).toBe(401);
    expect(unknownRes.body.message).toBe('Invalid email or password');
  });

  test('Upload magic-byte check blocks spoofed JPEG content before Cloudinary and accepts genuine PNG/WEBP', async () => {
    await seedAdmin();
    const adminLoginRes = await request(app).post('/api/admin/auth/login').send({
      email: 'sec.admin@example.com',
      password: 'AdminStrong@999',
    });
    const adminToken = adminLoginRes.body.data.token;

    // Spoofed file claiming .jpg + image/jpeg but containing plain text
    const spoofRes = await request(app)
      .post('/api/admin/vendors')
      .set('Authorization', `Bearer ${adminToken}`)
      .field('firmName', 'Spoof Cafe')
      .field('area', 'MG Road')
      .attach('image', Buffer.from('not really a jpeg image payload'), {
        filename: 'spoof.jpg',
        contentType: 'image/jpeg',
      });
    expect(spoofRes.status).toBe(400);
    expect(mockUploadToCloudinary).not.toHaveBeenCalled();

    // Valid PNG magic bytes -> 201
    const pngRes = await request(app)
      .post('/api/admin/vendors')
      .set('Authorization', `Bearer ${adminToken}`)
      .field('firmName', 'Real PNG Cafe')
      .field('area', 'MG Road')
      .attach('image', VALID_PNG_BUFFER, {
        filename: 'valid.png',
        contentType: 'image/png',
      });
    expect(pngRes.status).toBe(201);

    // Valid WEBP magic bytes -> 201
    const webpRes = await request(app)
      .post('/api/admin/vendors')
      .set('Authorization', `Bearer ${adminToken}`)
      .field('firmName', 'Real WEBP Cafe')
      .field('area', 'MG Road')
      .attach('image', VALID_WEBP_BUFFER, {
        filename: 'valid.webp',
        contentType: 'image/webp',
      });
    expect(webpRes.status).toBe(201);
  });

  test('Admin vs customer JWT lifetimes differ, production refuses <32 char JWT_SECRET, and unique email index exists', async () => {
    await seedAdmin('life.admin@example.com', 'AdminStrong@999');
    await seedCustomer('life.user@example.com', 'CustomerStrong@999');

    const userRes = await request(app).post('/api/auth/login').send({
      email: 'life.user@example.com',
      password: 'CustomerStrong@999',
    });
    const adminRes = await request(app).post('/api/admin/auth/login').send({
      email: 'life.admin@example.com',
      password: 'AdminStrong@999',
    });

    const userPayload = jwt.decode(userRes.body.data.token);
    const adminPayload = jwt.decode(adminRes.body.data.token);

    // In test setup: JWT_EXPIRES_IN=1h (3600s), ADMIN_JWT_EXPIRES_IN=30m (1800s)
    expect(userPayload.exp - userPayload.iat).toBe(3600);
    expect(adminPayload.exp - adminPayload.iat).toBe(1800);
    expect(adminPayload.exp - adminPayload.iat).toBeLessThan(
      userPayload.exp - userPayload.iat
    );

    // Production refuses short JWT_SECRET (< 32 chars)
    expect(() => validateJwtSecret('too_short_secret', 'production')).toThrow(
      /at least 32 characters/i
    );
    expect(() =>
      validateJwtSecret('a_very_secure_production_jwt_secret_key_32plus', 'production')
    ).not.toThrow();

    // Unique email index exists on User collection
    const userIndexes = await User.collection.indexes();
    const hasUniqueEmail = userIndexes.some(
      (idx) => idx.key && idx.key.email === 1 && idx.unique === true
    );
    expect(hasUniqueEmail).toBe(true);
  });

  test('Public catalog returns ETag + Cache-Control and responds 304 Not Modified on matching If-None-Match', async () => {
    await Vendor.create({
      firmName: 'Cache Kitchen',
      area: 'Koramangala',
      region: ['North Indian'],
      image: 'https://res.cloudinary.com/test-cloud/image/upload/v1/vendors/c.jpg',
    });

    const first = await request(app).get('/api/vendors');
    expect(first.status).toBe(200);
    expect(first.headers['cache-control']).toBe(
      'public, max-age=30, stale-while-revalidate=120'
    );
    expect(first.headers.etag).toBeTruthy();

    const second = await request(app)
      .get('/api/vendors')
      .set('If-None-Match', first.headers.etag);
    expect(second.status).toBe(304);
  });

  test('Allowed-origin CORS response exposes ETag and Retry-After headers', async () => {
    const res = await request(app)
      .get('/api/vendors')
      .set('Origin', 'http://localhost:5173');

    expect(res.status).toBe(200);
    expect(res.headers['access-control-allow-origin']).toBe(
      'http://localhost:5173'
    );
    const exposed = String(res.headers['access-control-expose-headers'] || '')
      .split(',')
      .map((h) => h.trim().toLowerCase());
    expect(exposed).toContain('etag');
    expect(exposed).toContain('retry-after');
  });
});
