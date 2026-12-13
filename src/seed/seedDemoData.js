const bcrypt = require('bcryptjs');
const { env } = require('../config/env');
const { connectDB, disconnectDB } = require('../config/db');
const { User } = require('../models/User');
const { Vendor } = require('../models/Vendor');
const { Product } = require('../models/Product');

async function seedDemoData() {
  if (env.nodeEnv === 'production') {
    console.error('Refusing to run demo seed script in production.');
    process.exit(1);
  }

  await connectDB();

  const demoPassword = process.env.DEMO_USER_PASSWORD || 'DemoUser@123';
  const passwordHash = await bcrypt.hash(demoPassword, 10);

  // 1. Seed demo customer accounts (idempotent)
  const demoUsers = [
    { username: 'Aarav Sharma', email: 'aarav.demo@example.com' },
    { username: 'Priya Verma', email: 'priya.demo@example.com' },
  ];

  for (const u of demoUsers) {
    const exists = await User.findOne({ email: u.email });
    if (!exists) {
      await User.create({
        username: u.username,
        email: u.email,
        passwordHash,
        role: 'user',
      });
    }
  }

  // 2. Seed demo vendors (idempotent by firmName)
  const demoVendors = [
    {
      firmName: 'Royal Biryani House',
      area: 'Indiranagar',
      region: ['South Indian', 'North Indian'],
      offer: '20% OFF above Rs 399',
      image:
        'https://images.unsplash.com/photo-1563379091339-03b21ab4a4f8?auto=format&fit=crop&w=800&q=80',
    },
    {
      firmName: 'Spice Garden Kitchen',
      area: 'Koramangala',
      region: ['North Indian', 'Chinese'],
      offer: 'Flat Rs 50 OFF',
      image:
        'https://images.unsplash.com/photo-1585937421612-70a008356fbe?auto=format&fit=crop&w=800&q=80',
    },
    {
      firmName: 'Urban Tandoor & Cafe',
      area: 'HSR Layout',
      region: ['North Indian', 'Bakery'],
      offer: 'Free Dessert above Rs 499',
      image:
        'https://images.unsplash.com/photo-1555939594-58d7cb561ad1?auto=format&fit=crop&w=800&q=80',
    },
  ];

  const savedVendors = {};
  for (const v of demoVendors) {
    let vendor = await Vendor.findOne({ firmName: v.firmName });
    if (!vendor) {
      vendor = await Vendor.create(v);
    }
    savedVendors[v.firmName] = vendor;
  }

  // 3. Seed demo products across all contract categories (idempotent by productName + vendorId)
  const demoProducts = [
    {
      vendorName: 'Royal Biryani House',
      productName: 'Hyderabadi Chicken Dum Biryani',
      price: 280,
      description: 'Slow-cooked basmati rice layered with spiced chicken and saffron.',
      category: 'Biryani',
      isAvailable: true,
      image:
        'https://images.unsplash.com/photo-1563379091339-03b21ab4a4f8?auto=format&fit=crop&w=800&q=80',
    },
    {
      vendorName: 'Royal Biryani House',
      productName: 'Paneer Tikka Starter',
      price: 210,
      description: 'Char-grilled cottage cheese cubes marinated in hung curd and spices.',
      category: 'Starters',
      isAvailable: true,
      image:
        'https://images.unsplash.com/photo-1567188040759-fb8a883dc6d8?auto=format&fit=crop&w=800&q=80',
    },
    {
      vendorName: 'Royal Biryani House',
      productName: 'Classic Mango Lassi',
      price: 95,
      description: 'Chilled Alphonso mango yogurt smoothie.',
      category: 'Beverages',
      isAvailable: true,
      image:
        'https://images.unsplash.com/photo-1553530666-ba11a7da3888?auto=format&fit=crop&w=800&q=80',
    },
    {
      vendorName: 'Spice Garden Kitchen',
      productName: 'Dal Makhani',
      price: 240,
      description: 'Overnight-simmered black lentils finished with cream and butter.',
      category: 'Veg',
      isAvailable: true,
      image:
        'https://images.unsplash.com/photo-1546833999-b9f581a1996d?auto=format&fit=crop&w=800&q=80',
    },
    {
      vendorName: 'Spice Garden Kitchen',
      productName: 'Butter Chicken',
      price: 320,
      description: 'Tandoori chicken simmered in rich tomato-cashew gravy.',
      category: 'Non-Veg',
      isAvailable: true,
      image:
        'https://images.unsplash.com/photo-1603894584373-5ac82b2ae398?auto=format&fit=crop&w=800&q=80',
    },
    {
      vendorName: 'Spice Garden Kitchen',
      productName: 'Kadai Paneer',
      price: 260,
      description: 'Paneer tossed with bell peppers and freshly ground kadai masala.',
      category: 'Main Course',
      isAvailable: true,
      image:
        'https://images.unsplash.com/photo-1631452180519-c014fe946bc7?auto=format&fit=crop&w=800&q=80',
    },
    {
      vendorName: 'Urban Tandoor & Cafe',
      productName: 'Gulab Jamun (2 pcs)',
      price: 110,
      description: 'Warm khoya dumplings soaked in cardamom rose syrup.',
      category: 'Desserts',
      isAvailable: true,
      image:
        'https://images.unsplash.com/photo-1666190094762-22111d53c569?auto=format&fit=crop&w=800&q=80',
    },
    {
      vendorName: 'Urban Tandoor & Cafe',
      productName: 'Veg Subz Biryani',
      price: 220,
      description: 'Fragrant rice cooked with seasonal vegetables and whole spices.',
      category: 'Biryani',
      isAvailable: true,
      image:
        'https://images.unsplash.com/photo-1642821373181-696a54913e93?auto=format&fit=crop&w=800&q=80',
    },
  ];

  for (const p of demoProducts) {
    const vendor = savedVendors[p.vendorName];
    if (!vendor) continue;

    const exists = await Product.findOne({
      productName: p.productName,
      vendorId: vendor._id,
    });
    if (!exists) {
      await Product.create({
        productName: p.productName,
        price: p.price,
        description: p.description,
        category: p.category,
        vendorId: vendor._id,
        isAvailable: p.isAvailable,
        image: p.image,
      });
    }
  }

  console.log('Demo vendors, products, and customer accounts seeded successfully.');
  await disconnectDB();
}

seedDemoData()
  .then(() => process.exit(0))
  .catch(async (err) => {
    console.error('Failed to seed demo data:', err.message);
    try {
      await disconnectDB();
    } catch (_e) {
      // ignore disconnect errors during failure
    }
    process.exit(1);
  });
