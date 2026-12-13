const STATS_CACHE_TTL_MS = 45 * 1000; // 45 seconds

const cache = new Map();

function getCachedStats(key) {
  const entry = cache.get(String(key));
  if (!entry) return null;

  if (Date.now() >= entry.expiresAt) {
    cache.delete(String(key));
    return null;
  }

  return entry.data;
}

function setCachedStats(key, data, ttlMs = STATS_CACHE_TTL_MS) {
  cache.set(String(key), {
    data,
    expiresAt: Date.now() + ttlMs,
  });
}

function invalidateStatsCache() {
  cache.clear();
}

module.exports = {
  STATS_CACHE_TTL_MS,
  getCachedStats,
  setCachedStats,
  invalidateStatsCache,
};
