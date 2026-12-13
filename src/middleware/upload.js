const multer = require('multer');
const path = require('path');
const { AppError } = require('../utils/apiResponse');

const ALLOWED_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const ALLOWED_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp']);
const MAX_FILE_SIZE_BYTES = 2 * 1024 * 1024; // 2 MB

// Verify genuine JPEG, PNG, or WEBP magic bytes before ever sending to Cloudinary
function hasValidImageMagicBytes(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4) {
    return false;
  }

  // JPEG: FF D8 FF
  const isJpeg =
    buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  if (isJpeg) return true;

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  const isPng =
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a;
  if (isPng) return true;

  // WEBP: "RIFF" at 0..3 and "WEBP" at 8..11
  const isWebp =
    buffer.length >= 12 &&
    buffer.toString('ascii', 0, 4) === 'RIFF' &&
    buffer.toString('ascii', 8, 12) === 'WEBP';
  if (isWebp) return true;

  return false;
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_FILE_SIZE_BYTES,
    files: 1,
  },
  fileFilter(_req, file, cb) {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const isValidMime = ALLOWED_MIME_TYPES.has(file.mimetype);
    const isValidExt = !ext || ALLOWED_EXTENSIONS.has(ext);

    if (!isValidMime || !isValidExt) {
      return cb(
        new AppError('Invalid image format. Only JPG, PNG, and WEBP are allowed.', 400, [
          {
            field: 'image',
            message: 'Only jpg, png, and webp images are allowed',
          },
        ])
      );
    }

    return cb(null, true);
  },
});

function uploadSingleImage(fieldName = 'image') {
  const middleware = upload.single(fieldName);

  return (req, res, next) => {
    middleware(req, res, (err) => {
      if (err) {
        if (err instanceof multer.MulterError) {
          if (err.code === 'LIMIT_FILE_SIZE') {
            return next(
              new AppError('Image size exceeds the 2 MB limit.', 400, [
                { field: fieldName, message: 'Image must be 2 MB or smaller' },
              ])
            );
          }
          return next(
            new AppError(err.message || 'File upload failed', 400, [
              { field: fieldName, message: err.message || 'Invalid file upload' },
            ])
          );
        }

        return next(err);
      }

      if (req.file && !hasValidImageMagicBytes(req.file.buffer)) {
        return next(
          new AppError(
            'Invalid image file content. Only genuine JPG, PNG, and WEBP images are allowed.',
            400,
            [
              {
                field: fieldName,
                message: 'Uploaded file signature does not match JPG, PNG, or WEBP',
              },
            ]
          )
        );
      }

      return next();
    });
  };
}

module.exports = {
  uploadSingleImage,
  hasValidImageMagicBytes,
};
