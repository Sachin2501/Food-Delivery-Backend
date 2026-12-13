const mongoose = require('mongoose');

const PRODUCT_CATEGORIES = [
  'Veg',
  'Non-Veg',
  'Starters',
  'Main Course',
  'Biryani',
  'Desserts',
  'Beverages',
];

const productSchema = new mongoose.Schema(
  {
    productName: {
      type: String,
      required: [true, 'Product name is required'],
      trim: true,
      maxlength: 140,
    },
    price: {
      type: Number,
      required: [true, 'Price is required'],
      min: [0, 'Price cannot be negative'],
    },
    description: {
      type: String,
      default: '',
      trim: true,
      maxlength: 500,
    },
    category: {
      type: String,
      required: [true, 'Category is required'],
      enum: PRODUCT_CATEGORIES,
    },
    vendorId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Vendor',
      required: [true, 'Vendor ID is required'],
    },
    isAvailable: {
      type: Boolean,
      default: true,
    },
    image: {
      type: String,
      required: [true, 'Image URL is required'],
      trim: true,
    },
  },
  {
    timestamps: true,
    versionKey: false,
  }
);

productSchema.index({ vendorId: 1, category: 1 });
productSchema.index({ vendorId: 1, isAvailable: 1 });
productSchema.index({ vendorId: 1, createdAt: -1 });
productSchema.index({ createdAt: -1 });
productSchema.index(
  { productName: 'text', description: 'text' },
  { name: 'product_text_search' }
);

const Product = mongoose.model('Product', productSchema);

module.exports = {
  Product,
  PRODUCT_CATEGORIES,
};
