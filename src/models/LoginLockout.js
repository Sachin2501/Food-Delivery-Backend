const mongoose = require('mongoose');

const loginLockoutSchema = new mongoose.Schema(
  {
    // SHA-256 hash of normalized email + client IP so an attacker on another network
    // cannot lock out a legitimate user's account
    keyHash: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },
    failedAttempts: {
      type: Number,
      default: 0,
      min: 0,
    },
    windowStart: {
      type: Date,
      default: Date.now,
    },
    lockedUntil: {
      type: Date,
      default: null,
    },
    expiresAt: {
      type: Date,
      required: true,
    },
  },
  {
    versionKey: false,
  }
);

// MongoDB TTL index automatically purges expired lockout records
loginLockoutSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

const LoginLockout = mongoose.model('LoginLockout', loginLockoutSchema);

module.exports = {
  LoginLockout,
};
