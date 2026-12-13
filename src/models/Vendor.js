const mongoose = require('mongoose');

const vendorSchema = new mongoose.Schema(
  {
    firmName: {
      type: String,
      required: [true, 'Restaurant name is required'],
      trim: true,
      maxlength: 120,
    },
    area: {
      type: String,
      required: [true, 'Area is required'],
      trim: true,
      maxlength: 120,
    },
    region: {
      type: [String],
      default: [],
    },
    offer: {
      type: String,
      default: '',
      trim: true,
      maxlength: 120,
    },
    image: {
      type: String,
      required: [true, 'Image URL is required'],
      trim: true,
    },
    createdAt: {
      type: Date,
      default: Date.now,
    },
  },
  {
    versionKey: false,
  }
);

vendorSchema.index({ createdAt: -1 });
vendorSchema.index({ region: 1 });
vendorSchema.index({ firmName: 1 });
vendorSchema.index({ area: 1 });
vendorSchema.index(
  { firmName: 'text', area: 'text', region: 'text' },
  { name: 'vendor_text_search' }
);

const Vendor = mongoose.model('Vendor', vendorSchema);

module.exports = {
  Vendor,
};
