const { calculateDeliveryFee, calculateGst } = require('../config/fees');

function roundMoney(amount) {
  return Math.round(amount * 100) / 100;
}

function calculateOrderPricing(items) {
  const rawSubtotal = items.reduce(
    (sum, item) => sum + Number(item.price) * Number(item.quantity),
    0
  );

  const subtotal = roundMoney(rawSubtotal);
  const deliveryFee = calculateDeliveryFee(subtotal);
  const gst = calculateGst(subtotal);
  const totalAmount = roundMoney(subtotal + deliveryFee + gst);
  const amountInPaise = Math.round(totalAmount * 100);

  return {
    subtotal,
    deliveryFee,
    gst,
    totalAmount,
    amountInPaise,
  };
}

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

module.exports = {
  roundMoney,
  calculateOrderPricing,
  escapeRegex,
};
