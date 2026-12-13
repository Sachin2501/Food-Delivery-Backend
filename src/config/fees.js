// Server is the single source of truth for fees (API Contract Section 6).
// Mirror these values in your client frontend src/config/fees.js for estimates.

const DELIVERY_FEE = 40;
const FREE_DELIVERY_THRESHOLD = 299;
const GST_RATE = 0.05;

function calculateDeliveryFee(subtotal) {
  // Change >= to > if your client frontend makes delivery free only strictly above 299
  return subtotal >= FREE_DELIVERY_THRESHOLD ? 0 : DELIVERY_FEE;
}

function calculateGst(subtotal) {
  // Change this rounding line if your client frontend rounds GST differently (e.g. Math.round(subtotal * GST_RATE))
  return Math.round(subtotal * GST_RATE * 100) / 100;
}

module.exports = {
  DELIVERY_FEE,
  FREE_DELIVERY_THRESHOLD,
  GST_RATE,
  calculateDeliveryFee,
  calculateGst,
};
