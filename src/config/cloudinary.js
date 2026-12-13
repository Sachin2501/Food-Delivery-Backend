const { v2: cloudinary } = require('cloudinary');
const { env } = require('./env');
const { AppError } = require('../utils/apiResponse');

let isConfigured = false;

function isCloudinaryConfigured() {
  return Boolean(
    env.cloudinary.cloudName &&
      env.cloudinary.apiKey &&
      env.cloudinary.apiSecret
  );
}

function configureCloudinary() {
  if (isConfigured) return true;

  if (!isCloudinaryConfigured()) {
    return false;
  }

  cloudinary.config({
    cloud_name: env.cloudinary.cloudName,
    api_key: env.cloudinary.apiKey,
    api_secret: env.cloudinary.apiSecret,
    secure: true,
  });

  isConfigured = true;
  return true;
}

// Configure eagerly only if credentials exist; never crash on startup if empty
configureCloudinary();

function uploadBufferToCloudinary(buffer, folder = 'food-delivery') {
  if (!configureCloudinary()) {
    return Promise.reject(
      new AppError(
        'Image upload service is not configured. Please set CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET.',
        503
      )
    );
  }

  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      {
        folder,
        resource_type: 'image',
        // Incoming transformation caps stored dimensions to 1200 px and optimizes quality/format
        // while still returning a standard /image/upload/... URL that frontends can transform (e.g. w_400).
        transformation: [
          {
            width: 1200,
            height: 1200,
            crop: 'limit',
            quality: 'auto',
            fetch_format: 'auto',
          },
        ],
      },
      (error, result) => {
        if (error) {
          return reject(
            new AppError('Failed to upload image to Cloudinary', 502)
          );
        }
        return resolve(result.secure_url);
      }
    );

    stream.end(buffer);
  });
}

function extractCloudinaryPublicId(imageUrl) {
  if (typeof imageUrl !== 'string' || !imageUrl.trim()) {
    return null;
  }

  let parsed;
  try {
    parsed = new URL(imageUrl.trim());
  } catch (_err) {
    return null;
  }

  if (!parsed.hostname.endsWith('cloudinary.com')) {
    return null;
  }

  const uploadMarker = '/image/upload/';
  const idx = parsed.pathname.indexOf(uploadMarker);
  if (idx === -1) {
    return null;
  }

  const afterUpload = parsed.pathname.slice(idx + uploadMarker.length);
  const segments = afterUpload.split('/').filter(Boolean);
  if (segments.length === 0) {
    return null;
  }

  // Strip optional transformation segments and version segment (v1234567890)
  const versionIndex = segments.findIndex((seg) => /^v\d+$/.test(seg));
  const publicIdSegments =
    versionIndex >= 0 ? segments.slice(versionIndex + 1) : segments;

  if (publicIdSegments.length === 0) {
    return null;
  }

  const joined = publicIdSegments.join('/');
  const withoutExt = joined.replace(/\.[^/.]+$/, '');
  return withoutExt || null;
}

async function deleteCloudinaryImage(imageUrl) {
  const publicId = extractCloudinaryPublicId(imageUrl);
  if (!publicId || !configureCloudinary()) {
    return false;
  }

  try {
    await cloudinary.uploader.destroy(publicId, { resource_type: 'image' });
    return true;
  } catch (err) {
    // Deletion failures must never block or fail API requests
    if (env.nodeEnv !== 'test') {
      console.warn(
        `[WARN] Failed to delete Cloudinary asset (${publicId}): ${err.message}`
      );
    }
    return false;
  }
}

module.exports = {
  cloudinary,
  isCloudinaryConfigured,
  uploadBufferToCloudinary,
  extractCloudinaryPublicId,
  deleteCloudinaryImage,
};
