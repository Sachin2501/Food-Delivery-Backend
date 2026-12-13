// HTTP Cache-Control helpers per API Contract Addendum v1.2 Section B

function setPublicCatalogCache(_req, res, next) {
  res.set('Cache-Control', 'public, max-age=30, stale-while-revalidate=120');
  return next();
}

function setPrivateRevalidateCache(_req, res, next) {
  res.set('Cache-Control', 'private, no-cache');
  return next();
}

function setNoStoreCache(_req, res, next) {
  res.set('Cache-Control', 'no-store');
  return next();
}

function defaultCacheControl(req, res, next) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.set('Cache-Control', 'no-store');
  } else {
    res.set('Cache-Control', 'private, no-cache');
  }
  return next();
}

module.exports = {
  setPublicCatalogCache,
  setPrivateRevalidateCache,
  setNoStoreCache,
  defaultCacheControl,
};
