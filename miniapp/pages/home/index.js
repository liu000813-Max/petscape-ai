const { listPets, listCareLogs, createCareLog, listCareReminders } = require('../../utils/request');
const { getSpeciesMeta } = require('../../utils/species');
const { track } = require('../../utils/analytics');
const { describeError } = require('../../utils/errors');
const { formatDateTime } = require('../../utils/format');
const { syncTabBar, openOfficialPosts } = require('../../utils/navigation');
const { recentWeights, weightChange, careAmountLabel, timePositions, chartDates } = require('../../utils/weight-records');
const { convertQuantity } = require('../../utils/quantity');
const { careFields, careRecordedAt, careSaveStatus, CARE_HISTORY_LIMIT } = require('../../utils/care-records');
const { slideDistance, animatePetTrack } = require('../../utils/pet-slide');
const { previousDate, readPlanHistory, planOnDate, feedingHistory, feedingCoverage, feedingStatus } = require('../../utils/feeding-plan');

function chartSummary(records) {
  const latest = records[records.length - 1] || null;
  const max = records.length ? Math.max(...records.map((record) => record.grams)) : 1;
  const positions = timePositions(records, 10, 234);
  const points = records.map((record, index) => ({ id: record.id, grams: record.grams,
    x: positions[index], y: 110 - record.grams / max * 100 }));
  const segments = points.slice(1).flatMap((point, index) => {
    const previous = points[index]; const dx = point.x - previous.x; const dy = point.y - previous.y;
    return dx > 0 ? [{ id: point.id, x: previous.x, y: previous.y, length: Math.hypot(dx, dy), angle: Math.atan2(dy, dx) * 180 / Math.PI }] : [];
  });
  return { latest, change: weightChange(records), count: records.length, dates: chartDates(records), points, segments,
    history: records.map((record) => ({ ...record, height: record.grams / max * 100, isLatest: record === latest })) };
}

const EMPTY_CHART = chartSummary([]);
const EMPTY_DAILY_RECORDS = { weightChart: EMPTY_CHART, feedingChart: EMPTY_CHART, latestFeeding: null, feedingText: '', careLatest: null };

const CARE_KINDS = [
  { kind: '喂食', icon: 'feeding', hint: '记录进食与食量' },
  { kind: '换水', icon: 'water', hint: '留下换水时间' },
  { kind: '清洁', icon: 'cleaning', hint: '记录清洁与整理' },
  { kind: '生病', icon: 'health', hint: '记录症状与观察' },
];

function latestCareRecord(logs, petId, kind) {
  const [log] = logs.filter((item) => item.petId === petId && item.kind === kind && Number.isFinite(Date.parse(item.recordedAt)))
    .sort((a, b) => Date.parse(b.recordedAt) - Date.parse(a.recordedAt) || String(b.id).localeCompare(String(a.id)));
  if (!log) return null;
  const food = kind === '喂食' ? /^食物：([^\r\n]+)/.exec(log.note || '')?.[1] || '' : '';
  return { ...log, food, time: formatDateTime(log.recordedAt), displayValue: careAmountLabel(log) || `已记录${kind}` };
}

function presentPet(pet) {
  const species = getSpeciesMeta(pet.speciesCode);
  return { ...pet, speciesLabel: pet.speciesCode === 'other' && pet.customSpeciesName ? pet.customSpeciesName : species.label,
    speciesEmoji: species.emoji, speciesImage: species.image, avatarUrl: pet.coverUrl || species.image };
}

Page({
  data: {
    brandLaunching: false,
    greeting: '',
    pet: null,
    pets: [],
    petCount: 0,
    selectedPetId: '',
    petIndex: 0,
    petPreviewMargin: 220,
    petSlideDuration: 280,
    petSlideTransform: '',
    petSliding: false,
    loading: true,
    loadError: '',
    loadErrorTitle: '',
    loadErrorDetail: '',
    mockMode: true,
    weightChart: EMPTY_CHART,
    feedingChart: EMPTY_CHART,
    weightLoading: false,
    weightSaving: false,
    weightError: '',
    weightDiagnostic: '',
    weightNotice: '',
    weightInput: '',
    weightUnit: 'g',
    activeModal: '',
    modalPetId: '',
    modalPetName: '',
    keyboardHeight: 0,
    quantityError: '',
    recordDate: '',
    recordTime: '',
    recordToday: '',
    timeError: '',
    saveCheck: '',
    checkingSave: false,
    weightChartMode: 'bar',
    feedingChartMode: 'bar',
    latestFeeding: null,
    feedingText: '',
    careKinds: CARE_KINDS,
    careKind: '',
    careValue: '',
    feedingGrams: '',
    careNote: '',
    careSaving: false,
    careNotice: '',
    careLatest: null,
    recordNotice: '',
    todayCareItems: [],
    todayCareLoading: false,
    todayCareError: false,
    todayCareLimited: false,
    todayCareExpanded: false,
    quickActions: [
      { title: '完善宠物档案', note: '记录物种与生活习性', path: '/pages/pet/index', tone: 'dark' },
      { title: '查看养护知识', note: '按物种快速查找', path: '/pages/knowledge/index', tone: 'light' },
    ],
    highlights: [
      { tag: '今日养护', title: '温度、湿度和躲避空间', note: '把知识变成每天能执行的小动作。' },
      { tag: '宠境观察', title: '让宠物的生活空间更像它自己', note: '从体型、习性和环境笔记开始了解它。' },
    ],
  },

  onShow() {
    clearTimeout(this.brandLaunchTimer);
    this.openingPetPage = false;
    const app = getApp();
    const brandLaunching = Boolean(app.takeBrandLaunch?.());
    const hour = new Date().getHours();
    const greeting = hour < 5 || hour >= 18 ? '晚上好' : hour < 12 ? '早上好' : '下午好';
    this.setData({ brandLaunching, greeting, mockMode: app.globalData.mockMode });
    syncTabBar(this, brandLaunching || Boolean(this.data.activeModal));
    if (brandLaunching) {
      this.brandLaunchTimer = setTimeout(() => {
        this.setData({ brandLaunching: false });
        syncTabBar(this, false);
        this.showHome();
      }, 420);
      return;
    }
    return this.showHome();
  },

  showHome() {
    if (getApp().openOnboarding?.(() => this.loadSummary())) return;
    if (this.isWriting() || this.data.activeModal) return;
    track('home.view');
    return this.loadSummary();
  },

  onHide() {
    clearTimeout(this.brandLaunchTimer);
    this.cancelPetSlide();
  },
  onUnload() {
    clearTimeout(this.brandLaunchTimer);
    clearTimeout(this.petSlideTimer);
    this.summarySequence = (this.summarySequence || 0) + 1;
    this.weightSequence = (this.weightSequence || 0) + 1;
    this.todayCareSequence = (this.todayCareSequence || 0) + 1;
  },

  async loadSummary() {
    if (this.isWriting() || this.data.activeModal) return;
    const sequence = (this.summarySequence || 0) + 1; this.summarySequence = sequence;
    this.weightSequence = (this.weightSequence || 0) + 1;
    this.todayCareSequence = (this.todayCareSequence || 0) + 1;
    this.cancelPetSlide();
    this.setData({ loading: true, loadError: '', loadErrorTitle: '', loadErrorDetail: '',
      todayCareItems: [], todayCareLoading: false, todayCareError: false, todayCareLimited: false });
    try {
      const result = await listPets();
      if (sequence !== this.summarySequence) return;
      const pets = (result.pets || []).map(presentPet);
      const pet = pets.find((item) => item.id === this.data.selectedPetId) || pets[0] || null;
      if (this.weightDrafts) for (const id of this.weightDrafts.keys()) if (!pets.some((item) => item.id === id)) this.weightDrafts.delete(id);
      const switched = (pet ? pet.id : '') !== this.data.selectedPetId;
      const sameVisiblePet = Boolean(pet && pet.id === this.data.pet?.id);
      this.setData({
        pet, pets, petCount: pets.length, selectedPetId: pet ? pet.id : '', petIndex: pet ? pets.findIndex((item) => item.id === pet.id) : 0, loading: false,
        ...(!sameVisiblePet ? { ...EMPTY_DAILY_RECORDS, weightLoading: false, weightError: '', weightDiagnostic: '' } : {}),
        ...(switched ? { weightInput: '', weightUnit: 'g', weightNotice: '', recordNotice: '' } : {}),
      });
      if (pet) await Promise.all([this.loadWeights({ keepVisible: sameVisiblePet }), this.loadTodayCare()]);
    } catch (error) {
      if (sequence !== this.summarySequence) return;
      this.setData({
        pet: null, pets: [], petCount: 0, petIndex: 0, loading: false,
        ...EMPTY_DAILY_RECORDS, weightLoading: false, weightError: '', weightDiagnostic: '',
        ...describeError(error),
      });
    }
  },

  async selectPet(event) {
    if (this.data.loading || this.isWriting() || this.data.activeModal) return;
    const pet = this.data.pets.find((item) => item.id === event.currentTarget.dataset.id);
    if (!pet || pet.id === this.data.selectedPetId) return;
    if (!this.weightDrafts) this.weightDrafts = new Map();
    this.weightDrafts.set(this.data.selectedPetId, {
      weightInput: this.data.weightInput, weightUnit: this.data.weightUnit,
      weightNotice: this.data.weightNotice,
    });
    this.setData({ pet, selectedPetId: pet.id, recordNotice: '', petSlideTransform: '', petSliding: false,
      petIndex: this.data.pets.findIndex((item) => item.id === pet.id), ...(this.weightDrafts.get(pet.id) || {
      weightInput: '', weightUnit: 'g', weightNotice: '',
    }) });
    await this.loadWeights();
  },

  async loadTodayCare() {
    if (this.data.loading || !this.data.pets.length) return;
    const sequence = (this.todayCareSequence || 0) + 1;
    this.todayCareSequence = sequence;
    const pets = this.data.pets;
    const today = formatDateTime(Date.now()).slice(0, 10);
    const items = [];
    let remaining = 2;
    let error = false;
    let limited = false;
    this.setData({ todayCareItems: [], todayCareLoading: true, todayCareError: false, todayCareLimited: false });
    const finish = (result) => {
      if (sequence !== this.todayCareSequence) return;
      remaining--;
      error = error || Boolean(result.error);
      limited = limited || Boolean(result.limited);
      items.push(...result.items);
      const priority = (item) => item.time.startsWith(today) ? 0 : 1;
      const sortedItems = [...items].sort((a, b) => priority(a) - priority(b) || a.time.localeCompare(b.time) || a.id.localeCompare(b.id));
      this.setData({ todayCareItems: sortedItems,
        todayCareLoading: remaining > 0, todayCareError: error, todayCareLimited: limited });
    };
    await Promise.all([
      this.readTodayReminders(pets, today),
      this.readTodayFeeding(pets, today),
    ].map(load => load.then(finish, () => finish({ items: [], error: true }))));
  },

  async readTodayReminders(pets, today) {
    const { reminders } = await listCareReminders({ limit: 100 });
    const names = new Map(pets.map(pet => [pet.id, pet.name]));
    const items = reminders.flatMap(reminder => {
      if (reminder.completedAt || !names.has(reminder.petId)) return [];
      const time = formatDateTime(reminder.dueAt);
      const date = time.slice(0, 10);
      if (!time || date > today) return [];
      return [{ id: 'reminder:' + reminder.id, petId: reminder.petId, petName: names.get(reminder.petId),
        reminderId: reminder.id, title: reminder.title, detail: date === today ? time.slice(11) : date.slice(5) + ' 已到期',
        action: '看提醒', time }];
    });
    return { items, limited: items.length >= 100 };
  },

  async readTodayFeeding(pets, today) {
    const dates = [previousDate(today), today];
    const items = [];
    let limited = false;
    let error = false;
    // Keep requests within the miniapp's socket budget even for large families.
    for (let index = 0; index < pets.length; index += 4) {
      await Promise.all(pets.slice(index, index + 4).map(async pet => {
        try {
          const changes = readPlanHistory(pet.id);
          const plannedDays = dates.filter(date => planOnDate(changes, date));
          if (!plannedDays.length) return;
          const { logs } = await listCareLogs({ petId: pet.id, limit: CARE_HISTORY_LIMIT });
          if (!Array.isArray(logs)) throw new Error('Invalid care history');
          const history = feedingHistory(logs, pet.id);
          const coveredFrom = feedingCoverage(logs, pet.id);
          for (const date of plannedDays) {
            const status = feedingStatus(date, today, true, history, coveredFrom);
            if (status === 'recorded') continue;
            if (status === 'unknown') {
              limited = true;
              continue;
            }
            const past = date < today;
            items.push({ id: 'feeding:' + pet.id + ':' + date, petId: pet.id, petName: pet.name,
              date, title: past ? '喂食待补记' : '计划喂食', detail: past ? '昨天' : '今天',
              action: past ? '补记喂食' : '记喂食', time: date });
          }
        } catch (_) { error = true; }
      }));
    }
    return { items, error, limited };
  },

  toggleTodayCare() {
    this.setData({ todayCareExpanded: !this.data.todayCareExpanded });
  },

  openTodayCare(event) {
    if (this.data.loading || this.isWriting() || this.data.activeModal || this.data.petSliding) return;
    const item = this.data.todayCareItems.find(entry => entry.id === event.currentTarget.dataset.id);
    if (!item || !this.data.pets.some(pet => pet.id === item.petId)) return;
    if (item.date && this.pendingCareSaves?.has(item.petId + ':喂食')) {
      wx.showToast({ title: '请先核对这只宠物的喂食记录', icon: 'none' });
      return;
    }
    const pet = `/pages/care-log/index?petId=${encodeURIComponent(item.petId)}`;
    this.openPetPage(item.reminderId ? pet + '&section=reminders&reminderId=' + encodeURIComponent(item.reminderId)
      : pet + '&kind=feeding&date=' + item.date);
  },

  onPetSwipe(event) {
    const { current: index, source } = event.detail;
    // Tapping a side avatar already selects it. Ignore the swiper's programmatic echo.
    if (source !== undefined && source !== 'touch') return;
    if (this.data.petSliding) return;
    if (!Number.isInteger(index) || !this.data.pets[index]) return;
    if (this.isWriting() || this.data.loading || this.data.activeModal) {
      // Saving replaces the swiper with a static selected portrait. Ignore any
      // change event already queued before that switch.
      this.setData({ petIndex: Math.max(0, this.data.pets.findIndex((pet) => pet.id === this.data.selectedPetId)) });
      return;
    }
    return this.selectPet({ currentTarget: { dataset: { id: this.data.pets[index].id } } });
  },

  onPetAvatarTap(event) {
    const { loading, activeModal, petSliding, petIndex, pets } = this.data;
    if (loading || this.isWriting() || activeModal || petSliding || this.openingPetPage) return;
    const index = pets.findIndex((pet) => pet.id === event.currentTarget.dataset.id);
    if (index < 0) return;
    if (index === petIndex) return this.openPet();
    this.pendingPetTap = pets[index].id;
    animatePetTrack(this, slideDistance(petIndex, index, pets.length));
  },

  finishPetSlide() {
    const id = this.pendingPetTap;
    if (!id) return;
    clearTimeout(this.petSlideTimer);
    this.pendingPetTap = null;
    const selection = this.selectPet({ currentTarget: { dataset: { id } } });
    if (this.data.petSliding) this.setData({ petSlideTransform: '', petSliding: false });
    return selection;
  },

  cancelPetSlide() {
    clearTimeout(this.petSlideTimer);
    this.pendingPetTap = null;
    if (this.data.petSliding) this.setData({ petSlideTransform: '', petSliding: false });
  },

  async loadWeights({ keepVisible = false } = {}) {
    const petId = this.data.selectedPetId;
    if (!petId || this.data.loading) return false;
    const sequence = (this.weightSequence || 0) + 1; this.weightSequence = sequence;
    this.setData({ weightLoading: true, weightError: '', weightDiagnostic: '', ...(keepVisible ? {} : EMPTY_DAILY_RECORDS) });
    try {
      const { logs } = await listCareLogs({ petId, limit: CARE_HISTORY_LIMIT });
      if (sequence !== this.weightSequence || petId !== this.data.selectedPetId) return false;
      if (!Array.isArray(logs)) throw new Error('Invalid care history');
      this.careHistory = logs;
      const latestFeeding = latestCareRecord(logs, petId, '喂食');
      const feedingChart = chartSummary(recentWeights(logs, petId, '喂食'));
      const feedingText = latestFeeding && latestFeeding.id !== feedingChart.latest?.id
        ? latestFeeding.value || latestFeeding.note || latestFeeding.displayValue : '';
      this.setData({ weightChart: chartSummary(recentWeights(logs, petId)), feedingChart, feedingText,
        latestFeeding, careLatest: this.data.careKind === '喂食' ? latestFeeding : latestCareRecord(logs, petId, this.data.careKind),
        weightLoading: false });
      return true;
    } catch (error) {
      if (sequence !== this.weightSequence || petId !== this.data.selectedPetId) return false;
      const diagnostic = describeError(error);
      this.setData({ ...EMPTY_DAILY_RECORDS, weightLoading: false, weightError: diagnostic.loadErrorTitle, weightDiagnostic: diagnostic.loadErrorDetail });
      return false;
    }
  },

  openWeightModal() {
    if (this.data.loading || this.data.petSliding || this.isWriting() || this.data.activeModal || !this.data.pet) return;
    this.setData({ activeModal: 'weight', modalPetId: this.data.selectedPetId, modalPetName: this.data.pet.name,
      weightNotice: '', ...this.modalDraftState('体重') });
    syncTabBar(this, true);
  },
  onWeightInput(event) {
    if (this.data.activeModal === 'weight' && this.canEditRecord()) {
      this.setData({ weightInput: event.detail.value, quantityError: '' });
    }
  },
  onFeedingGrams(event) {
    if (this.data.activeModal === 'care' && this.data.careKind === '喂食' && this.canEditRecord()) {
      this.setData({ feedingGrams: event.detail.value, quantityError: '' });
    }
  },
  onWeightUnit(event) {
    const unit = event.currentTarget.dataset.unit;
    if (this.data.activeModal !== 'weight' || !this.canEditRecord() || unit === this.data.weightUnit || (unit !== 'g' && unit !== 'kg')) return;
    const input = convertQuantity(this.data.weightInput, this.data.weightUnit, unit);
    if (input === null) {
      wx.showToast({ title: '切换会改变重量，请保留当前单位', icon: 'none' });
      return;
    }
    this.setData({ weightUnit: unit, weightInput: input, quantityError: '' });
  },

  saveWeight() {
    if (this.data.activeModal === 'weight') return this.submitHomeRecord();
  },

  isWriting() { return this.data.weightSaving || this.data.careSaving || this.data.checkingSave; },
  canEditRecord() { return Boolean(this.data.activeModal) && !this.data.saveCheck && !this.isWriting(); },
  stopTouch() {},

  onKeyboardHeightChange({ detail }) {
    if ((this.data.activeModal === 'weight' || this.data.activeModal === 'care') && Number.isFinite(detail.height)) {
      this.setData({ keyboardHeight: Math.max(0, detail.height) });
    }
  },

  dismissModal() {
    this.setData({ activeModal: '', modalPetId: '', modalPetName: '', keyboardHeight: 0, quantityError: '', timeError: '', saveCheck: '' });
    syncTabBar(this);
  },

  setChartMode(event) {
    const { mode, kind } = event.currentTarget.dataset;
    if (mode === 'bar' || mode === 'line') this.setData({ [kind === '喂食' ? 'feedingChartMode' : 'weightChartMode']: mode });
  },

  closeModal() {
    if (this.isWriting()) return;
    const { activeModal, modalPetId, careKind, recordDate, recordTime } = this.data;
    if (!activeModal) return;
    const key = `${modalPetId}:${activeModal === 'weight' ? '体重' : careKind}`;
    if (recordDate) {
      if (!this.recordTimeDrafts) this.recordTimeDrafts = new Map();
      this.recordTimeDrafts.set(key, { recordDate, recordTime });
    } else this.recordTimeDrafts?.delete(key);
    if (this.data.activeModal === 'care') {
      if (!this.careDrafts) this.careDrafts = new Map();
      this.careDrafts.set(key, {
        careValue: this.data.careValue, careNote: this.data.careNote, feedingGrams: this.data.feedingGrams,
      });
    }
    this.dismissModal();
  },

  openCareModal(event) {
    if (this.data.loading || this.data.petSliding || this.isWriting() || this.data.activeModal || !this.data.pet) return;
    const kind = event.currentTarget.dataset.kind;
    if (!CARE_KINDS.some(item => item.kind === kind)) return;
    const draft = this.careDrafts && this.careDrafts.get(`${this.data.selectedPetId}:${kind}`);
    this.setData({ activeModal: 'care', modalPetId: this.data.selectedPetId, modalPetName: this.data.pet.name, careKind: kind,
      careLatest: kind === '喂食' ? this.data.latestFeeding : null,
      ...this.modalDraftState(kind), ...(draft || { careValue: '', careNote: '', feedingGrams: '' }) });
    syncTabBar(this, true);
  },

  onCareValue(event) { if (this.data.activeModal === 'care' && this.canEditRecord()) this.setData({ careValue: event.detail.value }); },
  onCareNote(event) { if (this.data.activeModal === 'care' && this.canEditRecord()) this.setData({ careNote: event.detail.value }); },
  clearFeedingQuantity() {
    if (this.data.activeModal === 'care' && this.data.careKind === '喂食' && this.canEditRecord()) {
      this.setData({ feedingGrams: '', quantityError: '' });
    }
  },

  modalDraftState(kind) {
    const key = `${this.data.selectedPetId}:${kind}`;
    return { recordDate: '', recordTime: '', recordToday: formatDateTime(Date.now()).slice(0, 10), timeError: '', careNotice: '',
      saveCheck: this.pendingCareSaves?.has(key) ? 'pending' : '', ...this.recordTimeDrafts?.get(key) };
  },

  toggleRecordTime() {
    if (!this.canEditRecord()) return;
    const [today, time] = formatDateTime(Date.now()).split(' ');
    const reset = Boolean(this.data.recordDate);
    this.setData({ recordToday: today, recordDate: reset ? '' : today, recordTime: reset ? '' : time, timeError: '' });
  },

  onHomeRecordDate(event) {
    if (this.canEditRecord() && this.data.recordDate) this.setData({ recordDate: event.detail.value, timeError: '' });
  },

  onHomeRecordTime(event) {
    if (this.canEditRecord() && this.data.recordDate) this.setData({ recordTime: event.detail.value, timeError: '' });
  },

  saveCareRecord() {
    if (this.data.activeModal === 'care') return this.submitHomeRecord();
  },

  submitHomeRecord() {
    if (!this.canEditRecord() || this.data.weightLoading || this.data.weightError) return;
    const { activeModal, modalPetId: petId, careKind, careValue, careNote, feedingGrams, weightInput, weightUnit, recordDate, recordTime } = this.data;
    if (!petId || petId !== this.data.selectedPetId) return;
    const kind = activeModal === 'weight' ? '体重' : careKind;
    if (activeModal === 'care' && !CARE_KINDS.some(item => item.kind === kind)) return;
    const { value, note, error, field } = kind === '体重'
      ? careFields(kind, '', '', weightInput, weightUnit)
      : careFields(kind, careValue, careNote, feedingGrams);
    if (field === 'amount') { this.setData({ quantityError: error }); return; }
    if (error) { wx.showToast({ title: error, icon: 'none' }); return; }
    const recordedAt = careRecordedAt(recordDate, recordTime);
    if (!recordedAt) { this.setData({ timeError: '请选择有效且不晚于现在的时间' }); return; }
    return this.writeHomeRecord({ petId, kind, fields: { value, note, recordedAt },
      previousIds: new Set(this.careHistory.map(log => log.id)) });
  },

  async writeHomeRecord(attempt) {
    const { petId, kind, fields } = attempt;
    const key = `${petId}:${kind}`;
    const busyField = kind === '体重' ? 'weightSaving' : 'careSaving';
    this.setData({ [busyField]: true, careNotice: '', ...(kind === '体重' ? { weightNotice: '' } : { recordNotice: '' }) });
    try {
      try { await createCareLog({ petId, kind, ...fields }); }
      catch (error) {
        if (!this.pendingCareSaves?.has(key) && [400, 401, 403, 404, 422].includes(error?.statusCode)) {
          this.setData({ careNotice: '记录未保存，请检查后再试' });
          return;
        }
        if (!this.pendingCareSaves) this.pendingCareSaves = new Map();
        this.pendingCareSaves.set(key, attempt);
        this.setData({ saveCheck: 'pending' });
        return;
      }
      track('care.save');
      this.finishHomeRecord(attempt, await this.loadWeights());
    } finally { this.setData({ [busyField]: false }); }
  },

  finishHomeRecord({ petId, kind }, refreshed) {
    const key = `${petId}:${kind}`;
    this.pendingCareSaves?.delete(key);
    this.recordTimeDrafts?.delete(key);
    const message = refreshed ? `${kind}已保存` : `${kind}已保存，记录暂未刷新，请重试读取。`;
    if (kind === '体重') {
      this.weightDrafts?.delete(petId);
      this.setData({ weightInput: '', weightNotice: message });
    } else {
      this.careDrafts?.delete(key);
      this.setData({ careValue: '', careNote: '', feedingGrams: '', recordNotice: message });
    }
    this.dismissModal();
    wx.showToast({ title: `${kind}已保存`, icon: 'success' });
    if (kind === '喂食') this.loadTodayCare();
  },

  checkHomeSave() { return this.reconcileHomeRecord(false); },

  retryHomeSave() {
    if (this.isWriting() || this.data.saveCheck !== 'missing') return;
    const { modalPetId, activeModal, careKind } = this.data;
    const key = `${modalPetId}:${activeModal === 'weight' ? '体重' : careKind}`;
    const attempt = this.pendingCareSaves?.get(key);
    wx.showModal({
      title: '重试保存？',
      content: '近期记录未找到这笔提交。确认历史里没有这条记录后再重试。',
      confirmText: '核对并重试',
      success: ({ confirm }) => { if (confirm && attempt) return this.reconcileHomeRecord(true, attempt); },
    });
  },

  async reconcileHomeRecord(retry, expectedAttempt) {
    const { modalPetId, activeModal, careKind } = this.data;
    const kind = activeModal === 'weight' ? '体重' : careKind;
    const attempt = this.pendingCareSaves?.get(`${modalPetId}:${kind}`);
    if (!activeModal || !attempt || modalPetId !== this.data.selectedPetId || this.isWriting() || this.data.weightLoading) return;
    if (retry && (attempt !== expectedAttempt || this.data.saveCheck !== 'missing')) return;
    this.setData({ checkingSave: true, saveCheck: 'pending' });
    try {
      if (!await this.loadWeights()) { this.setData({ saveCheck: 'failed' }); return; }
      const status = careSaveStatus(this.careHistory, attempt);
      if (status === 'saved') this.finishHomeRecord(attempt, true);
      else if (status === 'missing' && retry) await this.writeHomeRecord(attempt);
      else this.setData({ saveCheck: status });
    } finally { this.setData({ checkingSave: false }); }
  },

  openDevice() {
    if (this.data.loading || this.data.petSliding || this.isWriting() || this.data.activeModal || !this.data.pet) return;
    this.openPetPage(`/pages/pet-devices/index?petId=${encodeURIComponent(this.data.pet.id)}`);
  },

  onAvatarError(event) {
    const id = event.currentTarget.dataset.id;
    const pets = this.data.pets.map((pet) => pet.id === id ? { ...pet, avatarUrl: pet.avatarUrl === pet.speciesImage ? '' : pet.speciesImage } : pet);
    this.setData({ pets, pet: pets.find((pet) => pet.id === this.data.selectedPetId) || null });
  },

  openAction(event) {
    if (this.isWriting() || this.data.activeModal) return;
    const url = event.currentTarget.dataset.path;
    if (url === '/pages/knowledge/index') openOfficialPosts();
    else if (url === '/pages/pet/index') wx.switchTab({ url });
    else wx.navigateTo({ url });
  },

  openPet() {
    if (this.data.loading || this.data.petSliding || this.isWriting() || this.data.activeModal) return;
    if (this.data.pet) this.openPetPage(`/pages/pet-detail/index?id=${encodeURIComponent(this.data.pet.id)}`);
    else wx.switchTab({ url: '/pages/pet/index' });
  },

  openCare() {
    if (this.data.loading || this.isWriting() || this.data.activeModal || this.data.petSliding) return;
    const petId = this.data.pet?.id;
    if (petId) this.openPetPage(`/pages/care-log/index?petId=${encodeURIComponent(petId)}`);
  },

  openFeedingPlan() {
    if (this.data.loading || this.isWriting() || this.data.activeModal || this.data.petSliding) return;
    const petId = this.data.pet?.id;
    if (petId) this.openPetPage(`/pages/feeding-plan/index?petId=${encodeURIComponent(petId)}`);
  },

  openPetPage(url) {
    if (this.openingPetPage) return;
    this.openingPetPage = true;
    wx.navigateTo({ url, fail: () => {
      this.openingPetPage = false;
      wx.showToast({ title: '页面未打开，请重试', icon: 'none' });
    } });
  },
});
