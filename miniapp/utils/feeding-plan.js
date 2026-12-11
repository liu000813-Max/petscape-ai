const { formatDateTime } = require('./format');
const { careAmountLabel, recentWeights, weightLabel } = require('./weight-records');
const { quantityInGrams } = require('./quantity');
const { CARE_HISTORY_LIMIT } = require('./care-records');

const DAY = 86400000;
const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];
const FIRST_DATE = '1900-01-01';
const LAST_DATE = '2100-12-31';
const FEEDING_STATUS = { planned: '计划喂食', pending: '待记录', backfill: '待补记', recorded: '已记录', unknown: '记录待核实' };

function dayNumber(day) {
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return NaN;
  const date = new Date(day + 'T00:00:00.000Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === day ? date.getTime() / DAY : NaN;
}

function dateKey(day) { return new Date(day * DAY).toISOString().slice(0, 10); }
function previousDate(date) { return dateKey(dayNumber(date) - 1); }

function validatePlan(input) {
  const { start, interval, mode, amount } = input || {};
  if (!Number.isFinite(dayNumber(start)) || start < FIRST_DATE || start > LAST_DATE) return { error: '请选择开始日期' };
  if (!/^\d{1,3}$/.test(interval) || Number(interval) < 1 || Number(interval) > 365) return { error: '周期请输入 1 至 365 天的整数' };
  if (mode === 'grams' && quantityInGrams(amount, 'g') === null) return { error: '请输入大于 0 的克数，最多一位小数' };
  if (mode === 'ratio' && (quantityInGrams(amount, 'g') === null || Number(amount) > 100)) return { error: '请输入大于 0、最多 100% 的比例，最多一位小数' };
  if (!['none', 'grams', 'ratio'].includes(mode)) return { error: '请选择食量方式' };
  return { plan: { start, interval: String(Number(interval)), mode, amount: mode === 'none' ? '' : String(Number(amount)) } };
}

function storageKey(petId) {
  const namespace = getApp().globalData.mockMode ? 'demo' : 'live';
  return 'petscape_feeding_plan_v1:' + namespace + ':' + encodeURIComponent(petId);
}

function readPlanHistory(petId) {
  const saved = wx.getStorageSync(storageKey(petId));
  if (saved == null || saved === '') return [];
  if (saved.version !== 2) {
    const { plan, error } = validatePlan(saved);
    if (error) throw new Error(error);
    return [{ from: plan.start, plan }];
  }
  if (!Array.isArray(saved.changes)) throw new Error('Invalid feeding plan history');
  let lastDate = '';
  return saved.changes.map(change => {
    const { from, plan: savedPlan } = change || {};
    if (!Number.isFinite(dayNumber(from)) || from <= lastDate) throw new Error('Invalid feeding plan date');
    lastDate = from;
    if (savedPlan === null) return { from, plan: null };
    const { plan, error } = validatePlan(savedPlan);
    if (error) throw new Error(error);
    return { from, plan };
  });
}

function savePlan(petId, plan, today = formatDateTime(Date.now()).slice(0, 10)) {
  const changes = readPlanHistory(petId).filter(change => change.from < today);
  changes.push({ from: today, plan });
  wx.setStorageSync(storageKey(petId), { version: 2, changes });
  return changes;
}

function planOnDate(changes, date) {
  for (let index = changes.length - 1; index >= 0; index--) {
    const { from, plan } = changes[index];
    if (from > date) continue;
    if (!plan) return null;
    const elapsed = dayNumber(date) - dayNumber(plan.start);
    return elapsed >= 0 && elapsed % Number(plan.interval) === 0 ? plan : null;
  }
  return null;
}

function feedingHistory(logs, petId) {
  const days = new Map();
  for (const log of logs) {
    if (log.petId !== petId || log.kind !== '喂食' || !log.recordedAt) continue;
    const time = formatDateTime(log.recordedAt);
    if (!time) continue;
    const day = time.slice(0, 10);
    if (!days.has(day)) days.set(day, []);
    days.get(day).push({ id: log.id, time: time.slice(11), amount: careAmountLabel(log), note: log.note });
  }
  return days;
}

function feedingCoverage(logs, petId) {
  if (logs.length < CARE_HISTORY_LIMIT) return '';
  const dates = logs.filter(log => log.petId === petId).map(log => formatDateTime(log.recordedAt).slice(0, 10)).sort();
  // The final date can be truncated in the middle of a day's records.
  return dates[0] ? dateKey(dayNumber(dates[0]) + 1) : null;
}

function feedingStatus(date, today, planned, history, coveredFrom = '') {
  if (history.has(date)) return 'recorded';
  if (!planned) return '';
  if (date > today) return 'planned';
  if (coveredFrom === null || date < coveredFrom) return 'unknown';
  return date < today ? 'backfill' : 'pending';
}

function calendarMonth(month, today, selected, changes, history, coveredFrom) {
  const start = dayNumber(month + '-01');
  const first = new Date(start * DAY);
  const leading = (first.getUTCDay() + 6) % 7;
  const end = dayNumber(changeMonth(month, 1) + '-01');
  return Array.from({ length: Math.ceil((leading + end - start) / 7) * 7 }, (_, index) => {
    const day = start - leading + index;
    const date = dateKey(day);
    if (day < start || day >= end) return { date, blank: true };
    const scheduled = Boolean(planOnDate(changes, date));
    const status = feedingStatus(date, today, scheduled, history, coveredFrom);
    return { date, day: Number(date.slice(-2)), today: date === today, selected: date === selected, status,
      label: date + (date === today ? ' 今天' : '') + (status ? ' ' + FEEDING_STATUS[status] : '') };
  });
}

function changeMonth(month, delta) {
  const date = new Date(dayNumber(month + '-01') * DAY);
  date.setUTCMonth(date.getUTCMonth() + delta);
  return date.toISOString().slice(0, 7);
}

function planPortion(plan, weight, historyError) {
  if (!plan || plan.mode === 'none') return { portion: '', basis: '' };
  if (plan.mode === 'grams') return { portion: plan.amount + ' g', basis: '固定克数' };
  if (!weight) return { portion: '', basis: historyError ? '体重记录读取失败' : '近期暂无可换算的体重记录' };
  return { portion: weightLabel(weight.grams * Number(plan.amount) / 100) + ' g',
    basis: `${weight.displayValue} g × ${plan.amount}% · 称重于 ${weight.time}` };
}

function latestWeight(logs, petId) {
  const weights = recentWeights(logs, petId);
  return weights[weights.length - 1] || null;
}

module.exports = { WEEKDAYS, FIRST_DATE, LAST_DATE, FEEDING_STATUS, dayNumber, previousDate, changeMonth, calendarMonth,
  validatePlan, readPlanHistory, savePlan, planOnDate, feedingHistory, feedingCoverage, feedingStatus, planPortion, latestWeight };
