const { quantityInGrams } = require('./quantity');

function careFields(kind, value, note, amount = '', unit = 'g') {
  value = value.trim();
  note = note.trim();
  if (kind === '生病' && !note) return { error: '请描述观察到的症状' };
  if (kind === '体重' || (kind === '喂食' && amount)) {
    const grams = quantityInGrams(amount, unit);
    if (grams === null) return { error: quantityInputError(amount, unit, kind), field: 'amount' };
    if (kind === '喂食' && value) note = note ? `食物：${value}\n${note}` : `食物：${value}`;
    value = `${grams}g`;
  }
  if (note.length > 2000) return { error: '请缩短食物说明或备注' };
  return { value: value || null, note: note || null };
}

function quantityInputError(amount, unit, kind) {
  const label = kind === '体重' ? '体重' : '喂食克数';
  if (!amount) return `请输入本次${label}`;
  if (/^\d*\.\d{2,}$/.test(amount)) return '最多填写一位小数';
  if (/^\d*\.$/.test(amount)) return '请补上小数点后的数字，或删掉小数点';
  if (!/^-?(?:\d+(?:\.\d)?|\.\d)$/.test(amount)) return '请输入数字';
  if (Number(amount) <= 0) return `${label}必须大于 0`;
  const limit = unit === 'kg' ? '1000 kg' : '100 万克';
  return `${label}不能超过 ${limit}`;
}

module.exports = { careFields };
