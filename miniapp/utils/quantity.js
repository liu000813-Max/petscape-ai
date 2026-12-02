const { weightInGrams } = require('./weight-records');

function quantityInGrams(value, unit) {
  if (typeof value !== 'string' || !/^(?:\d+(?:\.\d)?|\.\d)$/.test(value)) return null;
  return weightInGrams(value, unit);
}

function convertQuantity(value, from, to) {
  if (!value) return '';
  const grams = quantityInGrams(value, from);
  if (grams === null) return null;
  const converted = String(to === 'kg' ? grams / 1000 : grams);
  return quantityInGrams(converted, to) === grams ? converted : null;
}

module.exports = { convertQuantity, quantityInGrams };
