const http = require('http');
const { env, validateStartupEnv } = require('./config/env');
const { connectDB, disconnectDB } = require('./config/db');
const { initRealtime, closeRealtime } = require('./realtime');
const app = require('./app');

async function startServer() {
  validateStartupEnv();
  await connectDB();

  if (env.nodeEnv === 'production') {
    try {
      const syncAllIndexes = require('./scripts/createIndexes');
      const { seedAdmin } = require('./seed/seedAdmin');

      console.log('🔧 Running production startup setup...');
      await syncAllIndexes();
      console.log('✅ Indexes created/verified');
      await seedAdmin();
      console.log('✅ Admin user seeded/verified');
    } catch (err) {
      console.error('⚠️ Startup setup warning (non-fatal):', err.message);
    }
  }

  const server = http.createServer(app);
  initRealtime(server);

  // Tune HTTP keep-alive timeouts above Render's proxy idle timeout to avoid 502 resets
  server.keepAliveTimeout = 65000;
  server.headersTimeout = 66000;

  server.listen(env.port, () => {
    console.log(
      `Food Delivery Backend running in ${env.nodeEnv} mode on port ${env.port}`
    );
  });

  let isShuttingDown = false;
  const gracefulShutdown = async (signal) => {
    if (isShuttingDown) return;
    isShuttingDown = true;

    console.log(`${signal} received. Shutting down gracefully...`);
    try {
      await closeRealtime();
      await new Promise((resolve) => server.close(resolve));
      await disconnectDB();
      process.exit(0);
    } catch (err) {
      console.error('Error during graceful shutdown:', err.message);
      process.exit(1);
    }
  };

  process.on('SIGINT', () => gracefulShutdown('SIGINT'));
  process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
}

startServer().catch((err) => {
  console.error('Failed to start server:', err.message);
  process.exit(1);
});
