const mongoose = require('mongoose');
const { env } = require('./env');

mongoose.set('strictQuery', true);

const ATLAS_M0_POOL_OPTIONS = {
  maxPoolSize: 5,
  minPoolSize: 0,
  serverSelectionTimeoutMS: 10000,
  socketTimeoutMS: 30000,
};

async function connectDB(uri = env.mongoUri) {
  if (!uri) {
    throw new Error('MONGO_URI is required to connect to MongoDB.');
  }

  const conn = await mongoose.connect(uri, {
    ...ATLAS_M0_POOL_OPTIONS,
    autoIndex: env.nodeEnv !== 'production',
  });

  if (env.nodeEnv !== 'test') {
    console.log(`MongoDB connected: ${conn.connection.name}`);
  }

  return conn;
}

function getDB() {
  if (mongoose.connection.readyState !== 1 || !mongoose.connection.db) {
    throw new Error('MongoDB connection is not initialized.');
  }
  return mongoose.connection.db;
}

async function disconnectDB() {
  await mongoose.disconnect();
}

module.exports = {
  connectDB,
  getDB,
  disconnectDB,
  ATLAS_M0_POOL_OPTIONS,
};
