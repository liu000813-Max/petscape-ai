const { quantityInGrams } = require('./quantity');

function careFields(kind, value, note, amount = '', unit = 'g') {
  value = value.trim();
  note = note.trim();
  if (kind === '生病' && !note) return { error: '请描述观察到的症状' };
  if (kind === '体重' || (kind === '喂食' && amount)) {
    const grams = quantityInGrams(amount, unit);
    if (grams === null) return { error: kind === '体重' ? weightInputError(amount, unit) : '喂食克数须大于 0 且不超过 100 万克，最多一位小数' };
    if (kind === '喂食' && value) note = note ? `食物：${value}\n${note}` : `食物：${value}`;
    value = `${grams}g`;
  }
  if (note.length > 2000) return { error: '请缩短食物说明或备注' };
  return { value: value || null, note: note || null };
}

function weightInputError(amount, unit) {
  if (!amount) return '请输入本次体重';
  const limit = unit === 'kg' ? '1000 kg' : '100 万克';
  return `体重须大于 0 且不超过 ${limit}，最多一位小数`;
}

module.exports = { careFields, weightInputError };
