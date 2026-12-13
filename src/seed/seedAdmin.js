const bcrypt = require('bcryptjs');
const { env } = require('../config/env');
const { connectDB, disconnectDB } = require('../config/db');
const { User } = require('../models/User');

async function seedAdmin() {
  const email = env.adminSeed.email.trim().toLowerCase();
  const password = env.adminSeed.password;
  const name = env.adminSeed.name.trim();

  if (!email || !password || !name) {
    console.error(
      'Missing ADMIN_EMAIL, ADMIN_PASSWORD, or ADMIN_NAME in environment variables.'
    );
    process.exit(1);
  }

  if (password.length < 6) {
    console.error('ADMIN_PASSWORD must be at least 6 characters long.');
    process.exit(1);
  }

  await connectDB();

  const existing = await User.findOne({ email });
  if (existing) {
    if (existing.role !== 'admin') {
      existing.role = 'admin';
      existing.username = name;
      await existing.save();
      console.log(`Promoted existing account (${email}) to admin.`);
    } else {
      console.log(`Admin account already exists for ${email}. Skipping creation.`);
    }
    await disconnectDB();
    return;
  }

  const passwordHash = await bcrypt.hash(password, 10);

  await User.create({
    username: name,
    email,
    passwordHash,
    role: 'admin',
  });

  console.log(`Admin account created successfully for ${email} (${name}).`);
  await disconnectDB();
}

seedAdmin()
  .then(() => process.exit(0))
  .catch(async (err) => {
    console.error('Failed to seed admin:', err.message);
    try {
      await disconnectDB();
    } catch (_e) {
      // ignore disconnect errors during failure
    }
    process.exit(1);
  });
