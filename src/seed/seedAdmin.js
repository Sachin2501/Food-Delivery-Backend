const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const { env } = require('../config/env');
const { connectDB, disconnectDB } = require('../config/db');
const { User } = require('../models/User');

async function seedAdmin() {
  const email = env.adminSeed.email.trim().toLowerCase();
  const password = env.adminSeed.password;
  const name = env.adminSeed.name.trim();

  if (!email || !password || !name) {
    throw new Error(
      'Missing ADMIN_EMAIL, ADMIN_PASSWORD, or ADMIN_NAME in environment variables.'
    );
  }

  if (password.length < 6) {
    throw new Error('ADMIN_PASSWORD must be at least 6 characters long.');
  }

  const shouldManageConnection = mongoose.connection.readyState !== 1;
  if (shouldManageConnection) {
    await connectDB();
  }

  try {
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
  } finally {
    if (shouldManageConnection) {
      await disconnectDB();
    }
  }
}

if (require.main === module) {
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
}

module.exports = {
  seedAdmin,
};
