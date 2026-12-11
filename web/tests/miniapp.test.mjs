import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { CreatePetRequestSchema, UpdatePetRequestSchema } from '../../packages/server/src/contracts/pets.ts';
import { AnalyticsEventSchema } from '../../packages/server/src/contracts/community-content.ts';
import { quantityInGrams } from '../../miniapp/utils/quantity.js';

const root = fileURLToPath(new URL('../../miniapp/', import.meta.url));
const require = createRequire(path.join(root, 'app.js'));
const app = { globalData: { mockMode: true, apiBaseUrl: 'https://test.petscape.invalid' } };
const storage = new Map();
const notices = [];
let navigation;
function resetWx() {
  app.globalData.mockMode = true; storage.clear(); notices.length = 0;
  delete app.officialPostsEntry;
  delete app.communitySubmissionsEntry;
  globalThis.getApp = () => app;
  globalThis.getCurrentPages = () => [{ route: 'pages/home/index' }];
  globalThis.wx = {
    getStorageSync: (key) => storage.get(key), setStorageSync: (key, value) => storage.set(key, value), removeStorageSync: (key) => storage.delete(key),
    showToast: (value) => notices.push(value), showModal() {},
    navigateTo: (value) => { navigation = ['navigateTo', value.url]; }, switchTab: (value) => { navigation = ['switchTab', value.url]; }, navigateBack() {},
  };
}
resetWx();
const api = require(path.join(root, 'utils/request.js'));
function page(name, overrides = {}) {
  const filename = path.join(root, `pages/${name}/index.js`);
  delete require.cache[require.resolve(filename)];
  let result;
  globalThis.Page = (definition) => { result = definition; };
  const original = Object.fromEntries(Object.keys(overrides).map((key) => [key, api[key]]));
  Object.assign(api, overrides);
  try { require(filename); } finally { Object.assign(api, original); }
  result.data = structuredClone(result.data);
  result.setData = function (data) {
    for (const [key, value] of Object.entries(data)) {
      const parts = key.replace(/\[(\d+)\]/g, '.$1').split('.');
      const target = parts.slice(0, -1).reduce((object, part) => object[part], this.data);
      target[parts.at(-1)] = value;
    }
  };
  return result;
}
function files(directory) { return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => entry.isDirectory() ? files(path.join(directory, entry.name)) : [path.join(directory, entry.name)]); }
test.beforeEach(resetWx);

test('typed quantities accept positive values with one decimal across the supported range', () => {
  assert.equal(quantityInGrams('0.1', 'g'), 0.1);
  assert.equal(quantityInGrams('.3', 'kg'), 300);
  assert.equal(quantityInGrams('1000000', 'g'), 1000000);
  assert.equal(quantityInGrams('1000', 'kg'), 1000000);
  assert.equal(quantityInGrams('1000000.1', 'g'), null);
  assert.equal(quantityInGrams('1000.1', 'kg'), null);
  for (const value of ['', '0', '-1', '3.14', '2.']) {
    assert.equal(quantityInGrams(value, 'g'), null);
  }
});

test('numeric inputs update body weight and optional feeding grams without rounding extra decimals', async () => {
  const writes = [];
  const home = page('home', { ...careApi, createCareLog: async payload => { writes.push(payload); } });
  await home.loadSummary();
  home.openWeightModal();
  await home.saveWeight();
  assert.equal(home.data.quantityError, '请输入本次体重');
  home.onWeightUnit({ currentTarget: { dataset: { unit: 'kg' } } });
  assert.equal(home.data.quantityError, '');
  home.onWeightInput({ detail: { value: '0.32' } });
  await home.saveWeight();
  assert.equal(writes.length, 0);
  assert.equal(home.data.quantityError, '最多填写一位小数');
  assert.equal(home.data.weightInput, '0.32');
  home.onWeightInput({ detail: { value: '0.3' } });
  assert.equal(home.data.quantityError, '');
  assert.equal(home.data.weightInput, '0.3');
  await home.saveWeight();
  assert.equal(writes[0].value, '300g');

  home.openCareModal({ currentTarget: { dataset: { kind: '喂食' } } });
  home.onFeedingGrams({ detail: { value: '5.67' } });
  await home.saveCareRecord();
  assert.equal(writes.length, 1);
  assert.equal(home.data.quantityError, '最多填写一位小数');
  home.onFeedingGrams({ detail: { value: '5.6' } });
  home.onCareValue({ detail: { value: '主粮' } });
  await home.saveCareRecord();
  assert.equal(writes[1].value, '5.6g');
  assert.equal(home.data.feedingChart.history.length, 0, 'the isolated fixture intentionally reads no records');

  home.openCareModal({ currentTarget: { dataset: { kind: '喂食' } } });
  home.onFeedingGrams({ detail: { value: '0' } });
  await home.saveCareRecord();
  assert.equal(home.data.quantityError, '喂食克数必须大于 0');
  home.clearFeedingQuantity();
  assert.equal(home.data.feedingGrams, '');
  assert.equal(home.data.quantityError, '');
});

test('feeding without grams keeps its text record and only explicit grams enter the chart', async () => {
  const logs = [];
  const writes = [];
  const home = page('home', { ...careApi, listCareLogs: async () => ({ logs }),
    createCareLog: async payload => { writes.push(payload); logs.push({ id: `feeding-${writes.length}`, ...payload }); } });
  await home.loadSummary();
  home.openCareModal({ currentTarget: { dataset: { kind: '喂食' } } });
  home.onCareValue({ detail: { value: '主粮 2 份' } });
  await home.saveCareRecord();
  assert.equal(writes[0].value, '主粮 2 份');
  assert.deepEqual(home.data.feedingChart.history, []);

  home.openCareModal({ currentTarget: { dataset: { kind: '喂食' } } });
  home.onFeedingGrams({ detail: { value: '5.6' } });
  home.onCareValue({ detail: { value: '主粮' } });
  await home.saveCareRecord();
  assert.equal(writes[1].value, '5.6g');
  assert.equal(home.data.feedingChart.latest.grams, 5.6);
  home.openCareModal({ currentTarget: { dataset: { kind: '喂食' } } });
  home.onCareValue({ detail: { value: '湿粮半份' } });
  await home.saveCareRecord();
  assert.equal(home.data.latestFeeding.value, '湿粮半份');
  assert.equal(home.data.latestFeeding.id, 'feeding-3');
  assert.equal(home.data.feedingChart.latest.id, 'feeding-2');
});

test('care log input preserves the actual weight across units and saves feeding in the same format as home', async () => {
  const writes = [];
  const older = { id: 'older-amount', petId: 'pet-a', kind: '喂食', value: '5.625g', recordedAt: '2026-11-16T00:00:00Z' };
  const care = page('care-log', { ...careApi, createCareLog: async payload => { writes.push(payload); },
    listCareLogs: async () => ({ logs: [older] }), updateCareLog: async (id, payload) => { writes.push({ id, ...payload }); } });
  await care.onShow();
  care.onKindChange({ detail: { value: '3' } });
  care.onQuantityInput({ detail: { value: '320' } });
  care.onWeightUnit({ currentTarget: { dataset: { unit: 'kg' } } });
  assert.equal(care.data.amount, '320');
  assert.equal(care.data.unit, 'g');
  care.onQuantityInput({ detail: { value: '300' } });
  care.onWeightUnit({ currentTarget: { dataset: { unit: 'kg' } } });
  assert.equal(care.data.amount, '0.3');
  assert.equal(care.data.unit, 'kg');
  await care.submit();
  assert.equal(writes[0].value, '300g');
  care.onKindChange({ detail: { value: '0' } });
  care.onQuantityInput({ detail: { value: '5.' } });
  await care.submit();
  assert.equal(writes.length, 1);
  assert.match(care.data.quantityError, /小数点后/);
  assert.equal(care.data.amount, '5.');
  care.onQuantityInput({ detail: { value: '5.5' } });
  assert.equal(care.data.quantityError, '');
  care.onValueInput({ detail: { value: '主粮' } });
  await care.submit();
  assert.equal(writes[1].value, '5.5g');
  assert.equal(writes[1].note, '食物：主粮');
  care.openEdit({ currentTarget: { dataset: { id: older.id } } });
  assert.equal(care.data.preservedValue, older.value);
  care.onNoteInput({ detail: { value: '只改备注' } });
  await care.submit();
  assert.deepEqual(writes[2], { id: older.id, value: older.value, recordedAt: older.recordedAt, note: '只改备注' });
});

test('first guide leads a confirmed empty account to build a profile while review and skip return home', async () => {
  let route;
  wx.redirectTo = options => { route = options.url; options.success(); };
  wx.switchTab = options => { route = options.url; options.success(); };
  const first = page('onboarding', { listPets: async () => ({ pets: [] }) });
  await first.onLoad({ entry: 'first' });
  first.setData({ current: 2 });
  first.next();
  assert.equal(route, '/pages/pet-edit/index');
  const replay = page('onboarding', { listPets: async () => assert.fail('review does not need pet lookup') });
  await replay.onLoad({});
  replay.setData({ current: 2 });
  replay.next();
  assert.equal(route, '/pages/home/index');
  const skipped = page('onboarding', { listPets: async () => ({ pets: [] }) });
  await skipped.onLoad({ entry: 'first' });
  skipped.skip();
  assert.equal(route, '/pages/home/index');
});

test('growth album plus opens the matching pet editor and passes selected photos', async () => {
  const photos = [{ tempFilePath: '/camera.jpg', size: 120 }, { tempFilePath: '/album.png', size: 240 }];
  let received;
  let destination;
  let chosenCount = 0;
  wx.chooseMedia = ({ count, success }) => { chosenCount = count; success({ tempFiles: photos }); };
  const detail = page('pet-detail');
  detail.onLoad({ id: 'pet%2Fphoto' });
  detail.setData({ pet: { id: 'pet/photo', name: '团子' } });
  wx.navigateTo = options => {
    destination = options.url;
    options.success({ eventChannel: { emit(name, files) { assert.equal(name, 'growthPhotosChosen'); received = files; } } });
  };
  await detail.openGrowthEditor();
  assert.equal(chosenCount, 6);
  assert.equal(destination, '/pages/pet-growth-edit/index?petId=pet%2Fphoto');
  assert.deepEqual(received, photos);
  assert.equal(detail.data.choosingGrowthPhotos, false);

  let listener;
  const editor = page('pet-growth-edit', { getPet: async id => ({ id, name: '团子' }) });
  editor.getOpenerEventChannel = () => ({ on(name, callback) { assert.equal(name, 'growthPhotosChosen'); listener = callback; }, off() {} });
  await editor.onLoad({ petId: 'pet/photo' });
  listener(photos);
  assert.deepEqual(editor.data.photos.map(photo => photo.path), photos.map(photo => photo.tempFilePath));
});

test('growth editor keeps confirmed photo uploads when a later photo fails', async () => {
  const uploads = [];
  let payload;
  const pet = { id: 'growth-pet', name: '团子' };
  const form = page('pet-growth-edit', {
    getPet: async () => pet,
    uploadPetGrowthPhoto: async (id, photo) => {
      assert.equal(id, pet.id);
      uploads.push(photo.path);
      if (photo.path === '/second.png' && uploads.length === 2) {
        throw { statusCode: 503, requestId: '12345678-1234-1234-1234-123456789abc', data: { detail: 'private' } };
      }
      return { assetId: photo.path === '/first.png' ? 'asset-one' : 'asset-two' };
    },
    createPetGrowthEntry: async (id, input) => {
      payload = input;
      return { id: 'growth-entry', petId: id };
    },
  });
  wx.chooseMedia = ({ count, success }) => {
    assert.equal(count, 6);
    success({ tempFiles: [{ tempFilePath: '/first.png', size: 8 }, { tempFilePath: '/second.png', size: 8 }] });
  };
  wx.getFileSystemManager = () => ({
    readFile: ({ success }) => success({ data: Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]).buffer }),
  });
  await form.onLoad({ petId: pet.id });
  await form.choosePhotos();
  await form.save();
  assert.equal(form.data.saved, false);
  assert.equal(form.data.photos.length, 2);
  assert.equal(payload, undefined);
  assert.match(form.data.notice, /第 2 张照片上传失败.*HTTP 503.*12345678-1234-1234-1234-123456789abc/);
  assert.doesNotMatch(form.data.notice, /private/);
  await form.save();
  assert.equal(form.data.saved, true);
  assert.deepEqual(uploads, ['/first.png', '/second.png', '/second.png']);
  assert.deepEqual(payload.photoAssetIds, ['asset-one', 'asset-two']);
  assert.equal(payload.note, null);
});

test('returning from the album during a detail reload still opens the editor and releases the photo button', async () => {
  const pet = { id: 'growth-pet', name: '团子' };
  let finishLoad;
  let finishAlbum;
  let destination;
  const detail = page('pet-detail', {
    getPet: () => new Promise(resolve => { finishLoad = resolve; }),
    listCareLogs: async () => ({ logs: [] }),
    listPetGrowthEntries: async () => ({ entries: [], hasMore: false }),
  });
  detail.onLoad({ id: pet.id });
  detail.setData({ pet });
  wx.chooseMedia = ({ success }) => { finishAlbum = success; };
  wx.navigateTo = options => {
    destination = options.url;
    options.success({ eventChannel: { emit() {} } });
  };
  const choosing = detail.openGrowthEditor();
  assert.equal(detail.data.choosingGrowthPhotos, true);
  const refresh = detail.onShow();
  finishAlbum({ tempFiles: [{ tempFilePath: '/album.png', size: 120 }] });
  await choosing;
  finishLoad(pet);
  await refresh;
  assert.equal(detail.data.choosingGrowthPhotos, false);
  assert.equal(destination, '/pages/pet-growth-edit/index?petId=growth-pet');
});

test('owner profile reads independently of pet failures and refreshes on return', async () => {
  const me = page('me', { listPets: async () => { throw { statusCode: 503 }; }, getProfile: async () => ({ nickname: '麦麦', avatarUrl: 'https://private.example/avatar' }) });
  await me.onShow();
  assert.equal(me.data.ownerName, '麦麦'); assert.equal(me.data.pets.length, 0);
  me.openProfile(); assert.deepEqual(navigation, ['navigateTo', '/pages/profile-edit/index']);
  me.onOwnerAvatarError(); assert.equal(me.data.ownerAvatar, '');
});

test('owner profile failure never retains prior identity while pets stay usable', async () => {
  let reads = 0;
  const me = page('me', { listPets: async () => ({ pets: [{ id: 'a' }] }), getProfile: async () => { if (++reads === 1) return { nickname: 'old', avatarUrl: 'https://private.example/old' }; throw { statusCode: 503 }; } });
  await me.onShow(); await me.onShow();
  assert.equal(me.data.ownerName, '养宠人'); assert.equal(me.data.ownerAvatar, ''); assert.equal(me.data.pets.length, 1);
});

test('owner nickname and uploaded avatar reconcile together without a second upload or write', async () => {
  let uploads = 0; let writes = 0; let stored = { nickname: '原昵称', avatarAssetId: null, avatarUrl: null };
  const form = page('profile-edit', {
    getProfile: async () => stored,
    uploadOwnerAvatar: async () => { uploads++; return { assetId: 'owner-photo' }; },
    updateProfile: async (payload) => { writes++; stored = { ...payload, avatarUrl: 'https://private.example/new' }; throw { statusCode: 502 }; },
  });
  await form.onLoad(); form.setData({ nickname: '新昵称' }); form.applyPhoto({ path: '/crop.jpg', bytes: new ArrayBuffer(4), mime: 'image/jpeg' });
  await form.saveProfile(); await form.saveProfile();
  assert.equal(form.data.saved, true); assert.equal(form.data.uncertain, false);
  assert.equal(form.data.avatarPreview, 'https://private.example/new'); assert.equal(uploads, 1); assert.equal(writes, 1);
});

test('uncertain owner save blocks edits and retry until a read confirms both fields', async () => {
  let reads = 0; let uploads = 0; let writes = 0;
  let stored = { nickname: '原昵称', avatarAssetId: null, avatarUrl: null };
  const form = page('profile-edit', {
    getProfile: async () => { if (++reads === 2) throw { statusCode: 503 }; return stored; },
    uploadOwnerAvatar: async () => { uploads++; return { assetId: 'photo' }; },
    updateProfile: async (payload) => { writes++; if (writes === 1) throw { statusCode: 502 }; stored = { ...payload, avatarUrl: 'https://private.example/new' }; return stored; },
  });
  await form.onLoad(); form.setData({ nickname: '新昵称' }); form.applyPhoto({ path: '/crop.jpg' });
  await form.saveProfile(); assert.equal(form.data.uncertain, true);
  form.onNickname({ detail: { value: '误改' } }); form.cancelAvatar(); await form.saveProfile();
  assert.equal(form.data.nickname, '新昵称'); assert.equal(form.data.photoSelected, true); assert.equal(writes, 1);
  stored = { nickname: '旧昵称', avatarAssetId: 'photo', avatarUrl: null };
  await form.checkSave(); assert.equal(form.data.saved, false); assert.equal(form.data.uncertain, false);
  await form.saveProfile(); assert.equal(form.data.saved, true); assert.equal(uploads, 1); assert.equal(writes, 2);
});

test('WeChat chosen avatar is read as a local draft and nickname quick-fill uses the same save flow', async () => {
  let uploaded; let payload; let releaseRead;
  wx.canIUse = () => true;
  wx.getFileSystemManager = () => ({ readFile: ({ success }) => { releaseRead = () => success({ data: Uint8Array.from([137,80,78,71,13,10,26,10,0]).buffer }); } });
  const form = page('profile-edit', { getProfile: async () => ({ nickname: '', avatarAssetId: null, avatarUrl: null }), uploadOwnerAvatar: async p => { uploaded = p; return { assetId: 'wx-photo' }; }, updateProfile: async p => { payload = p; return { ...p, avatarUrl: 'https://private.example/wx' }; } });
  await form.onLoad();
  assert.equal(form.data.wechatAvatarSupported, true);
  const choosing = form.onWechatAvatar({ detail: { avatarUrl: '/wechat-cropped.png' } });
  await form.saveProfile(); assert.equal(payload, undefined);
  releaseRead(); await choosing;
  assert.equal(form.data.avatarPreview, '/wechat-cropped.png');
  assert.equal(uploaded, undefined);
  form.onNickname({ detail: { value: '微信昵称' } }); await form.saveProfile();
  assert.equal(uploaded.path, '/wechat-cropped.png'); assert.equal(payload.nickname, '微信昵称');
});

test('owner failed or canceled recrop preserves the selected draft and uploaded asset', async () => {
  const form = page('profile-edit', { getProfile: async () => ({ nickname: '麦', avatarAssetId: null, avatarUrl: null }) });
  await form.onLoad(); const draft = { path: '/crop.jpg', sourcePath: '/original.jpg' };
  form.applyPhoto(draft); form.uploadedPhotoId = 'photo';
  wx.cropImage = ({ fail }) => fail({ errMsg: 'cropImage:fail cancel' });
  await form.recropAvatar(); assert.equal(form.photoDraft, draft); assert.equal(form.uploadedPhotoId, 'photo');
});

test('owner submit uses the current native nickname form value and blocks duplicate saves', async () => {
  let finish; let writes = 0; let payload;
  const form = page('profile-edit', { getProfile: async () => ({ nickname: '旧昵称', avatarAssetId: null, avatarUrl: null }), updateProfile: input => { writes++; payload = input; return new Promise(resolve => { finish = resolve; }); } });
  await form.onLoad();
  const pending = form.saveProfile({ detail: { value: { nickname: '微信刚填入的昵称' } } });
  await form.saveProfile({ detail: { value: { nickname: '误点' } } });
  assert.equal(writes, 1); assert.equal(payload.nickname, '微信刚填入的昵称');
  finish({ ...payload, avatarUrl: null }); await pending;
  assert.equal(form.data.saved, true);
});

test('community displays the renamed topic while filters and publishing retain the accepted API topic', async () => {
  let filter; let submission;
  const list = page('community', { listCommunityPosts: async (params) => { filter = params; return { posts: [{ id: 'post-a', topic: '晒栖境', title: '分享' }] }; } });
  assert.equal(list.data.topicLabels[2], '晒宠境');
  await list.selectTopic({ currentTarget: { dataset: { topic: list.data.topics[2] } } });
  assert.equal(filter.topic, '晒栖境');
  assert.equal(list.data.posts[0].tag, '晒栖境');
  assert.equal(list.data.posts[0].topicLabel, '晒宠境');
  const detail = page('community-detail', { getCommunityPost: async () => ({ id: 'post-a', topic: '晒栖境' }), listCommunityComments: async () => ({ comments: [] }) });
  await detail.onLoad({ id: 'post-a' });
  assert.equal(detail.data.post.topicLabel, '晒宠境');
  const compose = page('community-edit', { createCommunityPost: async (data) => {
    submission = data; return { id: 'post-a', status: 'pending' };
  } });
  await compose.onLoad();
  compose.setData({ topicIndex: 1, title: '分享', body: '我的宠境' });
  assert.equal(compose.data.topicLabels[1], '晒宠境');
  await compose.submit();
  assert.equal(submission.topic, '晒栖境');
  assert.equal(compose.data.submitting, false);
  assert.equal(compose.data.submitted, true);
});

test('submitting a post returns to private submissions and allows navigation retry without reposting', async () => {
  const response = deferred();
  let composerOptions;
  let postsCreated = 0;
  let returnAttempts = 0;
  const community = page('community');
  wx.navigateTo = options => { composerOptions = options; };
  wx.showActionSheet = ({ success }) => success({ tapIndex: 0 });
  community.createPost();
  assert.equal(composerOptions.url, '/pages/community-edit/index?entry=photo');
  const compose = page('community-edit', { createCommunityPost: () => { postsCreated++; return response.promise; } });
  await compose.onLoad();
  const emitted = [];
  compose.getOpenerEventChannel = () => ({ emit(name) {
    emitted.push(name);
    composerOptions.events[name]();
  } });
  wx.navigateBack = options => {
    returnAttempts++;
    if (returnAttempts === 1) options.fail();
  };
  compose.setData({ title: '我的帖子', body: '等待审核' });
  const pending = compose.submit();
  await compose.submit();
  response.resolve({ id: 'post-new', status: 'pending' });
  await pending;
  await compose.submit();
  compose.openSubmissions();
  assert.deepEqual(emitted, ['communityPostSubmitted', 'communityPostSubmitted']);
  assert.equal(community.data.section, 'mine');
  assert.equal(postsCreated, 1);
  assert.equal(returnAttempts, 2);
});

test('growth photos reopen from an account-specific draft and submission reuses the same photo order on retry', async () => {
  const sent = [];
  const overrides = {
    listMyCommunityPosts: async () => ({ draftScope: 'owner' }),
    getPetGrowthEntry: async (petId, entryId) => {
      assert.deepEqual([petId, entryId], ['pet-a', 'growth-a']);
      return { photos: [{ assetId: 'from-growth', downloadUrl: 'https://example.invalid/fresh-preview' }] };
    },
    uploadCommunityPhoto: async () => ({ assetId: 'selected-from-album' }),
    createCommunityPost: async payload => {
      sent.push(structuredClone(payload));
      if (sent.length === 1) throw { statusCode: 503 };
      return { id: 'posted', status: 'pending' };
    },
  };
  const detail = page('pet-detail');
  detail.setData({ pet: { id: 'pet-a' }, growthEntries: [{ id: 'growth-a', photos: [
    { assetId: 'from-growth', downloadUrl: 'https://example.invalid/private' },
  ] }] });
  detail.shareGrowthPhoto({ currentTarget: { dataset: { entryId: 'growth-a' } } });
  assert.equal(navigation[1], '/pages/community-edit/index?source=growth&petId=pet-a&entryId=growth-a&assetId=from-growth');
  const entry = { source: 'growth', petId: 'pet-a', entryId: 'growth-a', assetId: 'from-growth' };
  const compose = page('community-edit', overrides);
  await compose.onLoad(entry);
  compose.onTitleInput({ detail: { value: '成长照片' } });
  wx.env = { USER_DATA_PATH: 'local' };
  wx.getFileSystemManager = () => ({
    readFile: ({ success }) => success({ data: new Uint8Array([255, 216, 255]).buffer }),
    copyFile: ({ success }) => success(), unlink() {},
  });
  wx.chooseMedia = ({ success }) => success({ tempFiles: [{ tempFilePath: '/temp/source.jpg', size: 3 }] });
  await compose.choosePhotos();
  const album = compose.data.photos[1];
  compose.changeOrder({ currentTarget: { dataset: { key: album.key, action: 'cover' } } });
  const draft = storage.get('petscape_community_draft:demo:owner');
  assert.deepEqual(draft.photos.map(photo => photo.entryId), [undefined, 'growth-a']);
  assert.equal(draft.photos[1].path, undefined);
  const other = page('community-edit', { listMyCommunityPosts: async () => ({ draftScope: 'someone-else' }) });
  await other.onLoad();
  assert.equal(other.data.title, '');
  assert.equal(other.data.photos.length, 0);
  await compose.submit();
  assert.equal(compose.data.uncertain, true);
  assert.deepEqual(sent[0].photoAssetIds, ['selected-from-album', 'from-growth']);
  const reopened = page('community-edit', overrides);
  await reopened.onLoad(entry);
  assert.equal(reopened.data.uncertain, true);
  assert.equal(reopened.data.photos[1].path, 'https://example.invalid/fresh-preview');
  await reopened.submit();
  assert.deepEqual(sent[1], sent[0]);
  assert.equal(storage.has('petscape_community_draft:demo:owner'), false);
  assert.deepEqual(navigation, ['switchTab', '/pages/community/index']);
});

test('my submissions show review decisions, load more and discard a response after leaving', async () => {
  const late = deferred();
  const post = (id, status) => ({ id, status, title: id, body: '正文', topic: '晒栖境', createdAt: '2026-11-26T08:00:00Z' });
  let reads = 0;
  const community = page('community', {
    listMyCommunityPosts: ({ offset }) => {
      if (offset) return Promise.resolve({ posts: [post('three', 'rejected'), post('four', 'archived')], nextOffset: null });
      if (++reads > 1) return late.promise;
      return Promise.resolve({ posts: [post('one', 'pending'), post('two', 'published')], nextOffset: 2 });
    },
  });
  await community.selectSection({ currentTarget: { dataset: { section: 'mine' } } });
  community.toggleSubmission({ currentTarget: { dataset: { id: 'one' } } });
  assert.equal(community.data.expandedPostId, 'one');
  await community.loadMoreMyPosts();
  assert.deepEqual(community.data.myPosts.map(item => item.statusLabel), ['待审核', '已发布', '未通过', '已下架']);
  const pending = community.onShow();
  community.onHide();
  late.resolve({ posts: [post('five', 'pending')], nextOffset: null });
  await pending;
  assert.deepEqual(community.data.myPosts, []);
  assert.equal(community.data.expandedPostId, '');
});

function tabBar() {
  const filename = path.join(root, 'custom-tab-bar/index.js');
  delete require.cache[require.resolve(filename)];
  let definition;
  globalThis.Component = (value) => { definition = value; };
  require(filename);
  return { ...definition.methods, data: structuredClone(definition.data), setData(value) { Object.assign(this.data, value); } };
}

test('my pets rejects an old successful response after the current read fails', async () => {
  let finish;
  let reads = 0;
  const me = page('me', { listPets: () => ++reads === 1 ? new Promise((resolve) => { finish = resolve; }) : Promise.reject({ statusCode: 503 }) });
  const old = me.onShow();
  await me.onShow();
  finish({ pets: [{ id: 'old-pet', name: '不应残留' }] });
  await old;
  assert.deepEqual(me.data.pets, []);
  assert.equal(me.data.loaded, false);
  assert.equal(me.data.loading, false);
  assert.match(me.data.loadErrorDetail, /SERVICE_UNAVAILABLE/);
});

test('my pet card opens only a loaded pet and image fallback stops after species image', async () => {
  const me = page('me', { listPets: async () => ({ pets: [{ id: 'my/pet', speciesCode: 'rat', coverUrl: 'https://private.example/pet' }] }) });
  await me.onShow();
  navigation = undefined;
  me.openPetDetail({ currentTarget: { dataset: { id: 'someone-else' } } });
  assert.equal(navigation, undefined);
  me.openPetDetail({ currentTarget: { dataset: { id: 'my/pet' } } });
  assert.deepEqual(navigation, ['navigateTo', '/pages/pet-detail/index?id=my%2Fpet']);
  me.onAvatarError({ currentTarget: { dataset: { id: 'my/pet', src: 'https://private.example/pet' } } });
  assert.equal(me.data.pets[0].avatarUrl, '/assets/species-rat.png');
  me.onAvatarError({ currentTarget: { dataset: { id: 'my/pet', src: 'https://private.example/pet' } } });
  assert.equal(me.data.pets[0].avatarUrl, '/assets/species-rat.png');
  me.onAvatarError({ currentTarget: { dataset: { id: 'my/pet', src: '/assets/species-rat.png' } } });
  assert.equal(me.data.pets[0].avatarUrl, '');
});

test('my pet stack centers the tapped card, keeps its identity after reorder, and opens it once', async () => {
  let pets = [{ id: 'first', name: '米粒' }, { id: 'second', name: '团子' }, { id: 'third', name: '豆豆' }];
  const routes = [];
  const me = page('me', { listPets: async () => ({ pets }) });
  wx.navigateTo = ({ url }) => routes.push(url);
  await me.onShow();
  const tap = (id) => me.openPetDetail({ currentTarget: { dataset: { id } } });
  assert.equal(me.data.previousPetIndex, 2);
  tap('second');
  tap('second');
  assert.equal(me.data.petSliding, true);
  assert.deepEqual(routes, []);
  me.finishPetSlide();
  assert.equal(me.data.selectedPetId, 'second');
  me.onPetSwipe({ detail: { current: 2, source: '' } });
  assert.equal(me.data.selectedPetId, 'second');
  me.onPetSwipe({ detail: { current: 2, source: 'touch' } });
  assert.equal(me.data.selectedPetId, 'third');
  pets = [pets[2], pets[1], pets[0]];
  await me.onShow();
  assert.equal(me.data.petIndex, 0);
  tap('first');
  me.onHide();
  assert.equal(me.data.petSliding, false);
  assert.equal(me.data.selectedPetId, 'third');
  tap('third');
  tap('third');
  assert.deepEqual(routes, ['/pages/pet-detail/index?id=third']);
  pets = [pets[1]];
  await me.onShow();
  assert.equal(me.data.selectedPetId, 'second');
  assert.equal(me.data.previousPetIndex, -1);
});

test('custom navigation keeps actual route after failure and ignores duplicate or unknown taps', () => {
  const bar = tabBar();
  let call;
  wx.switchTab = (options) => { call = options; };
  const vibrations = [];
  wx.vibrateShort = ({ type }) => { vibrations.push(type); };
  bar.sync();
  bar.switchTab({ currentTarget: { dataset: { path: 'pages/me/index' } } });
  assert.equal(call.url, '/pages/me/index');
  call.fail();
  bar.switchTab({ currentTarget: { dataset: { path: 'pages/pet/index' } } });
  assert.equal(call.url, '/pages/me/index');
  call.complete();
  assert.equal(bar.data.selected, 'pages/home/index');
  call = undefined;
  bar.switchTab({ currentTarget: { dataset: { path: 'pages/viewer/index' } } });
  assert.equal(call, undefined);
  assert.deepEqual(vibrations, []);
  globalThis.getCurrentPages = () => [{ route: 'pages/pet/index', data: {} }];
  bar.sync();
  assert.equal(bar.data.selected, 'pages/pet/index');
});

test('tab navigation vibrates once after switching and works when haptics are unavailable', () => {
  const bar = tabBar();
  let route = 'pages/home/index';
  let pending;
  const vibrations = [];
  globalThis.getCurrentPages = () => [{ route, data: {} }];
  wx.switchTab = (options) => { pending = options; };
  wx.vibrateShort = ({ type, fail }) => { vibrations.push(type); fail(); };
  const tap = (path) => bar.switchTab({ currentTarget: { dataset: { path } } });

  tap(route);
  assert.equal(pending, undefined);
  tap('pages/pet/index');
  assert.deepEqual(vibrations, []);
  route = 'pages/pet/index';
  pending.success();
  pending.complete();
  assert.deepEqual(vibrations, ['light']);
  assert.equal(bar.data.selected, route);

  delete wx.vibrateShort;
  tap('pages/me/index');
  route = 'pages/me/index';
  pending.success();
  pending.complete();
  assert.deepEqual(vibrations, ['light']);
  assert.equal(bar.data.selected, route);
  assert.equal(notices.length, 0);
});

test('four tabs and custom component resources agree with the native app manifest', () => {
  const config = JSON.parse(fs.readFileSync(path.join(root, 'app.json')));
  const { TABS, syncTabBar } = require(path.join(root, 'utils/navigation.js'));
  assert.equal(config.tabBar.custom, true);
  assert.deepEqual(TABS.map(({ text }) => text), ['首页', '宠物', '社区', '我的']);
  assert.deepEqual(config.tabBar.list, TABS.map(({ pagePath, text }) => ({ pagePath, text })));
  const bar = tabBar();
  for (const extension of ['.js', '.json', '.wxml', '.wxss']) assert.ok(fs.existsSync(path.join(root, 'custom-tab-bar/index' + extension)));
  assert.equal(typeof bar.switchTab, 'function');
  for (const tab of TABS) {
    assert.ok(config.pages.includes(tab.pagePath));
    for (const color of ['white', 'gray']) assert.ok(fs.existsSync(path.join(root, `assets/nav-${tab.icon}-${color}.png`)));
    globalThis.getCurrentPages = () => [{ route: tab.pagePath, data: {} }];
    bar.sync();
    assert.equal(bar.data.selected, tab.pagePath);
    syncTabBar({ route: tab.pagePath, getTabBar: () => bar });
    assert.equal(bar.data.selected, tab.pagePath);
  }
});

test('home modal hides custom navigation through onShow and cannot be closed during a write', () => {
  const home = page('home');
  const states = [];
  home.getTabBar = () => ({ setData: (state) => states.push(state) });
  home.setData({ loading: false, pet: { id: 'a', name: '团子' }, selectedPetId: 'a' });
  for (const open of [() => home.openWeightModal(), () => home.openCareModal({ currentTarget: { dataset: { kind: '喂食' } } })]) {
    open();
    assert.equal(states.at(-1).hidden, true);
    home.onShow();
    assert.equal(states.at(-1).hidden, true);
    home.setData({ weightSaving: true }); home.closeModal();
    assert.equal(states.at(-1).hidden, true);
    home.setData({ weightSaving: false }); home.closeModal();
    assert.equal(states.at(-1).hidden, false);
  }
});

test('the custom tab bar stays hidden while the home launch screen is visible', () => {
  const home = { route: 'pages/home/index', data: { brandLaunching: true } };
  globalThis.getCurrentPages = () => [home];
  const bar = tabBar();
  bar.sync();
  assert.equal(bar.data.hidden, true);
  home.data.brandLaunching = false;
  bar.sync();
  assert.equal(bar.data.hidden, false);
});

test('settings refresh preserves session and reports failed reads without a success notice', async () => {
  storage.set('petscape_session_token', 'keep-this');
  let finish; let reads = 0;
  const settings = page('settings', { listPets: () => { reads++; return new Promise((resolve, reject) => { finish = { resolve, reject }; }); } });
  const first = settings.refreshData();
  await settings.refreshData();
  assert.equal(reads, 1);
  finish.resolve({ pets: [{ id: 'a' }, { id: 'b' }] }); await first;
  assert.match(settings.data.refreshNotice, /2/);
  const second = settings.refreshData();
  finish.reject({ statusCode: 502 }); await second;
  assert.equal(settings.data.refreshNotice, '');
  assert.match(settings.data.loadErrorDetail, /SERVICE_UNAVAILABLE/);
  assert.equal(storage.get('petscape_session_token'), 'keep-this');
});

test('settings permissions open only after a tap and failed permission entry gives feedback', () => {
  const settings = page('settings');
  let options;
  wx.openSetting = (value) => { options = value; };
  settings.onLoad();
  assert.equal(options, undefined);
  settings.openPermissions();
  options.fail();
  assert.match(notices.at(-1).title, /权限设置/);
});

test('new profiles offer the first care record for the saved pet even after navigation fails', async () => {
  const pet = { id: 'new-pet', name: '团子', speciesCode: 'rat' };
  let creates = 0;
  let updates = 0;
  const routes = [];
  wx.redirectTo = (options) => routes.push(options);
  const form = page('pet-edit', {
    createPet: async ({ name }) => { creates++; assert.equal(name, pet.name); return pet; },
    updatePet: async () => { updates++; },
  });
  form.setData({ 'form.name': '  ' + pet.name + '  ', 'form.speciesCode': pet.speciesCode });
  await form.submit();
  assert.equal(form.data.profileCreated, true);
  assert.equal(form.data.saving, false);
  assert.equal(form.data.id, pet.id);
  assert.equal(form.data.form.name, pet.name);
  const choose = (kind) => form.openFirstCare({ currentTarget: { dataset: { kind } } });
  choose('weight');
  choose('feeding');
  assert.equal(routes.length, 1);
  assert.equal(routes[0].url, '/pages/care-log/index?petId=new-pet&quick=weight');
  routes[0].fail();
  assert.equal(form.data.leaving, false);
  await form.submit();
  assert.equal(creates, 1);
  assert.equal(updates, 0);
  choose('feeding');
  const destination = new URL(routes[1].url, 'https://test.petscape.invalid');
  const care = page('care-log', { ...careApi, listPets: async () => ({ pets: [...carePets, pet] }) });
  care.onLoad(Object.fromEntries(destination.searchParams));
  await care.onShow();
  assert.equal(care.data.selectedPetId, pet.id);
  assert.equal(care.data.composerOpen, true);
  assert.equal(care.recordKind(), '喂食');
});

test('skipping the first record leaves the profile saved and ordinary edits keep their existing exit', async () => {
  let back;
  let home;
  wx.navigateBack = (options) => { back = options; };
  wx.switchTab = (options) => { home = options.url; };
  const created = page('pet-edit');
  created.setData({ profileCreated: true, id: 'new-pet', isEdit: true });
  created.skipFirstCare();
  assert.equal(created.data.leaving, true);
  back.fail();
  assert.equal(home, '/pages/home/index');

  const edit = page('pet-edit', { updatePet: async () => {} });
  edit.setData({ id: 'pet-a', isEdit: true, 'form.name': '米粒', 'form.speciesCode': 'rat' });
  await edit.submit();
  assert.equal(edit.data.profileCreated, false);
  assert.equal(notices.at(-1).title, '档案已更新');
  edit.onUnload();
});

test('pet photo partial failure preserves the new pet ID and retries without duplicating the pet', async () => {
  let creates = 0; let uploads = 0; const changes = [];
  const form = page('pet-edit', {
    createPet: async () => { creates++; return { id: 'new-pet' }; },
    uploadPetPhoto: async () => { uploads++; if (uploads === 1) throw new Error('offline'); return { assetId: 'photo-a' }; },
    updatePet: async (id, data) => { changes.push({ id, data }); return { id, ...data }; },
  });
  form.setData({ 'form.name': '团子', 'form.speciesCode': 'rat' });
  form.photoDraft = { path: '/temporary.jpg', bytes: new ArrayBuffer(4), mime: 'image/jpeg' };
  await form.submit();
  assert.equal(form.data.id, 'new-pet'); assert.equal(form.data.isEdit, true);
  assert.equal(form.data.profileCreated, false);
  assert.match(form.data.photoNotice, /档案已保存/);
  await form.submit();
  assert.equal(creates, 1); assert.equal(uploads, 2);
  assert.equal(form.data.profileCreated, true);
  assert.ok(changes.some(({ id, data }) => id === 'new-pet' && data.coverAssetId === 'photo-a'));
});

test('uncertain cover patch is reconciled before retry and successful upload is reused', async () => {
  let uploads = 0; let patch = 0; let serverCover = null;
  const form = page('pet-edit', {
    uploadPetPhoto: async () => { uploads++; return { assetId: 'photo-a' }; },
    updatePet: async (id, data) => { if (data.coverAssetId) { patch++; serverCover = data.coverAssetId; throw { statusCode: 502 }; } return { id }; },
    getPet: async () => ({ id: 'pet-a', coverAssetId: serverCover }),
  });
  form.setData({ id: 'pet-a', isEdit: true, 'form.name': '团子', 'form.speciesCode': 'rat' });
  form.photoDraft = { path: '/temporary.jpg', bytes: new ArrayBuffer(4), mime: 'image/jpeg' };
  await form.submit();
  assert.equal(uploads, 1); assert.equal(patch, 1);
  assert.equal(form.photoDraft, null);
});

test('species stage references update options but never choose a stage for the owner', () => {
  const form = page('pet-edit');
  form.setData({ 'form.speciesCode': 'gecko', 'form.lifeStage': 'adult' });
  form.onInput({ currentTarget: { dataset: { field: 'breed' } }, detail: { value: '豹纹守宫' } });
  assert.match(form.data.lifeStageOptions[1].label, /7.*12/);
  assert.equal(form.data.form.lifeStage, 'adult');
  form.onInput({ currentTarget: { dataset: { field: 'breed' } }, detail: { value: '守宫' } });
  assert.ok(form.data.lifeStageOptions.slice(0, 4).every((item) => item.label.includes('年月待核实')));
});

test('pet list shows stored photo and falls back per pet if its signed image cannot load', async () => {
  const list = page('pet', { listPets: async () => ({ pets: [{ id: 'pet-a', speciesCode: 'rat', coverUrl: 'https://private.example/photo' }] }) });
  await list.onShow();
  assert.equal(list.data.pets[0].speciesImage, 'https://private.example/photo');
  list.onAvatarError({ currentTarget: { dataset: { id: 'pet-a' } } });
  assert.equal(list.data.pets[0].speciesImage, '/assets/species-rat.png');
});

test('recrop cancellation preserves photo draft and upload identity; pending crop blocks save and undo', async () => {
  let finish; let writes = 0;
  const form = page('pet-edit', { createPet: async () => { writes++; } });
  const draft = { path: '/crop.png', sourcePath: '/source.jpg', bytes: new ArrayBuffer(4), mime: 'image/png' };
  form.photoDraft = draft; form.uploadedPhotoId = 'existing-upload';
  form.setData({ photoSelected: true, photoPreview: draft.path, photoNotice: '已裁切', 'form.name': '团子' });
  wx.cropImage = ({ fail }) => { finish = fail; };
  const operation = form.recropPhoto();
  assert.equal(form.data.choosingPhoto, true);
  form.cancelPhoto(); await form.submit();
  assert.equal(form.photoDraft, draft); assert.equal(writes, 0);
  finish({ errMsg: 'cropImage:fail cancel' }); await operation;
  assert.equal(form.photoDraft, draft); assert.equal(form.uploadedPhotoId, 'existing-upload');
  assert.equal(form.data.photoPreview, draft.path); assert.equal(form.data.choosingPhoto, false);
});

test('every registered native page has resources and all WXML handlers exist', () => {
  const config = JSON.parse(fs.readFileSync(path.join(root, 'app.json')));
  for (const source of files(root)) {
    if (source.endsWith('.json')) JSON.parse(fs.readFileSync(source));
    if (source.endsWith('.js')) new vm.Script(fs.readFileSync(source, 'utf8'), { filename: source });
  }
  for (const item of config.pages) {
    for (const extension of ['.js', '.json', '.wxml', '.wxss']) assert.ok(fs.existsSync(path.join(root, item + extension)), item + extension);
    const definition = page(item.split('/')[1]);
    const wxml = fs.readFileSync(path.join(root, item + '.wxml'), 'utf8');
    for (const binding of wxml.matchAll(/(?:bind|catch)(?:tap|input|change|submit|confirm)="([A-Za-z_][\w]*)"/g)) assert.equal(typeof definition[binding[1]], 'function', `${item}: ${binding[1]}`);
  }
});

test('local assets fit the main package budget and official species retain image fallbacks', () => {
  const size = files(root).filter((file) => !file.endsWith('.md')).reduce((total, file) => total + fs.statSync(file).size, 0);
  assert.ok(size < 1800000, `main package sources too large: ${size}`);
  const { SPECIES_OPTIONS, getSpeciesMeta } = require(path.join(root, 'utils/species.js'));
  assert.deepEqual(SPECIES_OPTIONS.map((item) => item.value), ['rat', 'gecko', 'snake', 'parrot', 'spider', 'other']);
  for (const item of SPECIES_OPTIONS.slice(0, 5)) assert.ok(fs.existsSync(path.join(root, item.image)));
  assert.equal(getSpeciesMeta('unknown').value, 'other');
});

test('home and old knowledge entry route into official community posts and preserve species filters', async () => {
  page('home').openAction({ currentTarget: { dataset: { path: '/pages/knowledge/index' } } });
  assert.deepEqual(navigation, ['switchTab', '/pages/community/index']);
  const community = page('community');
  await community.onShow();
  assert.equal(community.data.section, 'official');
  assert.equal(app.officialPostsEntry, undefined);
  await community.selectCategory({ currentTarget: { dataset: { category: '鹦鹉' } } });
  assert.equal(community.data.articles.length, 1);
  assert.equal(community.data.articles[0].category, '鹦鹉');
  page('knowledge').onLoad();
  await community.onShow();
  assert.equal(community.data.category, '全部');
  assert.ok(community.data.articles.length > 1);
});

test('official bookmarks persist across list and article and skip withdrawn articles', async () => {
  const community = page('community');
  const select = (section) => community.selectSection({ currentTarget: { dataset: { section } } });
  await select('official');
  const id = community.data.articles[0].id;
  community.starArticle({ currentTarget: { dataset: { id } } });
  assert.equal(community.data.articles[0].starred, true);
  community.openArticle({ currentTarget: { dataset: { id } } });
  assert.deepEqual(navigation, ['navigateTo', `/pages/article/index?id=${id}`]);
  const detail = page('article');
  await detail.onLoad({ id });
  assert.equal(detail.data.starred, true);
  require(path.join(root, 'utils/official-bookmarks.js')).toggleBookmark('withdrawn');
  await select('saved');
  assert.deepEqual(community.data.articles.map(item => item.id), [id]);
  detail.starArticle();
  await community.onShow();
  assert.deepEqual(community.data.articles, []);
});

test('late load of official posts cannot overwrite bookmarks view', async () => {
  const pending = deferred();
  const community = page('community', { listArticles: () => pending.promise });
  const select = (section) => community.selectSection({ currentTarget: { dataset: { section } } });
  const old = select('official');
  await select('saved');
  pending.resolve({ articles: [{ id: 'late' }] });
  await old;
  assert.equal(community.data.section, 'saved');
  assert.deepEqual(community.data.articles, []);
});

test('pending posts and comments never appear as publicly published content in preview', async () => {
  const before = (await api.listCommunityPosts()).posts.length;
  const post = await api.createCommunityPost({ title: '待审', body: '尚未发布', topic: '经验' });
  assert.equal(post.status, 'pending');
  assert.equal((await api.listCommunityPosts()).posts.length, before);
  assert.equal((await api.listMyCommunityPosts()).posts.find(item => item.id === post.id)?.status, 'pending');
  await assert.rejects(api.getCommunityPost(post.id), error => error.statusCode === 404);
  const comment = await api.createCommunityComment('mock-post-1', { body: '待审评论' });
  assert.equal(comment.postId, 'mock-post-1');
  assert.equal((await api.listCommunityComments('mock-post-1')).comments.some((item) => item.id === comment.id), false);
});

test('like retries are idempotent and native page updates visible state', async () => {
  const community = page('community'); await community.loadPosts();
  const original = community.data.posts[0].likes;
  const id = community.data.posts[0].id;
  await api.toggleCommunityPostLike(id, true);
  assert.equal((await api.toggleCommunityPostLike(id, true)).likeCount, original + 1);
  await api.toggleCommunityPostLike(id, false);
  await community.loadPosts();
  await community.likePost({ currentTarget: { dataset: { id } } });
  assert.equal(community.data.posts[0].liked, true);
  await community.likePost({ currentTarget: { dataset: { id } } });
  assert.equal(community.data.posts[0].likes, original);
});

test('care logs remain attached to the selected pet and reminders complete idempotently', async () => {
  const pet = await api.createPet({ name: '第二只宠物', speciesCode: 'parrot' });
  const care = page('care-log'); await care.onShow();
  assert.equal(care.data.pets[0].id, pet.id);
  await care.onPetChange({ detail: { value: '1' } });
  const selectedPetId = care.data.pets[1].id;
  care.setData({ note: '固定测试记录', value: '320g' }); await care.submit();
  assert.equal(care.data.petIndex, 1);
  assert.equal(care.data.logs[0].petId, selectedPetId);
  care.setData({ reminderTitle: '更换饮水' }); await care.addReminder();
  const reminder = care.data.reminders[0]; assert.ok(reminder);
  await care.completeReminder({ currentTarget: { dataset: { id: reminder.id } } });
  const completedAt = care.data.reminders[0].completedAt; assert.ok(completedAt);
  assert.equal((await api.completeCareReminder(reminder.id)).completedAt, completedAt);
});

test('service filters exclude a different city and type', async () => {
  assert.equal((await api.listServiceProviders({ city: '深圳', serviceType: '护理' })).providers.length, 0);
  assert.equal((await api.listServiceProviders({ city: '深圳', serviceType: '寄养' })).providers.length, 1);
});

test('native detail page reports missing content and request errors never recurse through analytics', async () => {
  const detail = page('article'); await detail.onLoad({ id: 'missing' });
  assert.match(detail.data.error, /不存在/);
  app.globalData.mockMode = false;
  const calls = [];
  wx.request = (options) => { calls.push(options.url); options.success({ statusCode: 503, data: {}, header: { 'x-request-id': 'request-proof' } }); };
  await assert.rejects(() => api.listArticles(), (error) => error.requestId === 'request-proof');
  assert.equal(calls.length, 2);
  assert.match(calls[1], /analytics\/events$/);
});

test('parallel protected requests share one wx.login exchange', async () => {
  app.globalData.mockMode = false;
  let logins = 0;
  wx.login = ({ success }) => { logins += 1; queueMicrotask(() => success({ code: 'one-code' })); };
  wx.request = (options) => {
    const auth = options.url.endsWith('/auth/login');
    if (!auth) assert.equal(options.header['X-PetScape-Session'], 'server-session');
    options.success({ statusCode: 200, data: auth ? { sessionToken: 'server-session' } : { pets: [] } });
  };
  await Promise.all([api.listPets(), api.listPets()]); assert.equal(logins, 1);
});

test('classified native failures retain the existing server analytics contract', async () => {
  app.globalData.mockMode = false;
  const events = [];
  wx.request = (options) => {
    if (options.url.endsWith('/analytics/events')) {
      AnalyticsEventSchema.parse(options.data); events.push(options.data);
      options.success({ statusCode: 202, data: {} });
    } else options.fail({ errMsg: 'request:fail ssl hand shake error private-value' });
  };
  await assert.rejects(api.listArticles(), (error) => error.code === 'TLS_FAILED');
  assert.equal(events.length, 1);
  assert.equal(events[0].properties.code, 'network');
  assert.equal(JSON.stringify(events).includes('private-value'), false);
});

test('native pet form submits all six species including the required custom species name', async () => {
  const saved = [];
  for (const [index, speciesCode] of ['rat', 'gecko', 'snake', 'parrot', 'spider', 'other'].entries()) {
    const form = page('pet-edit', { createPet: async (payload) => { CreatePetRequestSchema.parse(payload); saved.push(payload); return { id: 'saved' }; } });
    form.onInput({ currentTarget: { dataset: { field: 'name' } }, detail: { value: '小团子' } });
    form.onSpeciesChange({ detail: { value: String(index) } });
    if (speciesCode === 'other') form.onInput({ currentTarget: { dataset: { field: 'customSpeciesName' } }, detail: { value: ' 刺猬 ' } });
    await form.submit();
  }
  assert.equal(saved.length, 6);
  assert.equal(saved.at(-1).customSpeciesName, '刺猬');
});

test('native edit form restores other species and clears optional fields in the API contract', async () => {
  const saved = [];
  const form = page('pet-edit', {
    getPet: async () => ({ name: '团子', speciesCode: 'other', customSpeciesName: '刺猬', breed: '原品种', environmentNotes: '原环境', specialNeeds: '原需求' }),
    updatePet: async (id, payload) => { UpdatePetRequestSchema.parse(payload); saved.push({ id, payload }); },
  });
  wx.setNavigationBarTitle = () => {};
  await form.onLoad({ id: 'own-pet' });
  assert.equal(form.data.form.customSpeciesName, '刺猬');
  assert.equal(form.data.speciesOptions[form.data.speciesIndex].value, 'other');
  assert.equal(form.data.lifeStageOptions[form.data.lifeStageIndex].value, 'unknown');
  form.onSpeciesChange({ detail: { value: '0' } });
  for (const field of ['breed', 'environmentNotes', 'specialNeeds']) form.onInput({ currentTarget: { dataset: { field } }, detail: { value: ' ' } });
  await form.submit();
  assert.equal(saved[0].id, 'own-pet');
  for (const key of ['customSpeciesName', 'breed', 'environmentNotes', 'specialNeeds']) assert.equal(saved[0].payload[key], null, key);
});

test('native form rejects unnamed other species before sending', async () => {
  let requests = 0;
  let finish;
  const pending = new Promise((resolve) => { finish = resolve; });
  const form = page('pet-edit', { createPet: async () => { requests += 1; return pending; } });
  form.onInput({ currentTarget: { dataset: { field: 'name' } }, detail: { value: '团子' } });
  form.onSpeciesChange({ detail: { value: '5' } });
  // Do not hang the test if the old implementation sends the invalid form.
  const invalid = form.submit(); finish({ id: 'saved' }); await invalid;
  assert.equal(requests, 0);
  assert.match(notices.at(-1).title, /物种/);
});

test('native form ignores repeated save taps while a request is pending', async () => {
  let requests = 0;
  let finish;
  const pending = new Promise((resolve) => { finish = resolve; });
  const form = page('pet-edit', { createPet: async () => { requests += 1; return pending; } });
  form.onInput({ currentTarget: { dataset: { field: 'name' } }, detail: { value: '团子' } });
  await form.submit();
  assert.equal(requests, 0, 'a new profile needs an explicit species');
  form.onSpeciesChange({ detail: { value: '0' } });
  const first = form.submit(); const second = form.submit();
  finish({ id: 'saved' });
  await Promise.all([first, second]);
  assert.equal(requests, 1);
});

test('personal account blocks embedded workbench even if its flag is accidentally enabled', () => {
  const { canUseEmbeddedWorkbench } = require(path.join(root, 'utils/capabilities.js'));
  assert.equal(canUseEmbeddedWorkbench({ accountType: 'personal', webViewEnabled: true }), false);
  assert.equal(canUseEmbeddedWorkbench({ accountType: 'organization', webViewEnabled: false }), false);
  assert.equal(canUseEmbeddedWorkbench({ accountType: 'organization', webViewEnabled: true }), true);
  const viewer = page('viewer'); viewer.onLoad({ projectId: 'saved-project', title: '米粒的栖境' });
  assert.equal(viewer.data.url, '');
  assert.equal(viewer.data.projectTitle, '米粒的栖境');
  viewer.openPets(); assert.deepEqual(navigation, ['switchTab', '/pages/pet/index']);
  viewer.openCare(); assert.deepEqual(navigation, ['navigateTo', '/pages/care-log/index']);
});

test('home loads the pet independently of project APIs and exposes native care and profile entries', async () => {
  let projectRequests = 0;
  const home = page('home', {
    listPets: async () => ({ pets: [{ id: 'pet', name: '团子', speciesCode: 'other', customSpeciesName: '刺猬' }] }),
    listProjects: async () => { projectRequests += 1; throw new Error('unavailable'); },
  });
  await home.onShow();
  assert.equal(home.data.pet.speciesLabel, '刺猬');
  assert.equal(home.data.loading, false);
  assert.equal(projectRequests, 0);
  home.openCare(); assert.deepEqual(navigation, ['navigateTo', '/pages/care-log/index?petId=pet']);
  const action = home.data.quickActions.find((item) => item.path === '/pages/pet/index'); assert.ok(action);
  home.openAction({ currentTarget: { dataset: action } });
  assert.deepEqual(navigation, ['switchTab', '/pages/pet/index']);
});

function deferred() {
  let resolve; let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const carePets = [{ id: 'pet-a', name: '米粒' }, { id: 'pet-b', name: '团子' }];
const careApi = {
  listPets: async () => ({ pets: carePets }),
  listCareLogs: async () => ({ logs: [] }),
  listCareReminders: async () => ({ reminders: [] }),
};

test('feeding plan calendar separates scheduled days and timed feeding records across months', () => {
  const { calendarMonth, changeMonth, dayNumber, validatePlan, feedingHistory, planPortion } = require(path.join(root, 'utils/feeding-plan.js'));
  const today = '2024-02-29';
  const { plan } = validatePlan({ start: today, interval: '2', mode: 'ratio', amount: '18' });
  assert.match(validatePlan({ ...plan, interval: '' }).error, /周期/);
  assert.match(validatePlan({ ...plan, amount: '18.25' }).error, /一位/);
  assert.ok(Number.isNaN(dayNumber('2026-02-29')));
  const recordedAt = new Date('2024-02-29T10:15:00').toISOString();
  const history = feedingHistory([
    { id: 'own', petId: 'pet-a', kind: '喂食', value: '4.5g', recordedAt },
    { id: 'another', petId: 'pet-b', kind: '喂食', value: '30g', recordedAt },
    { id: 'weight', petId: 'pet-a', kind: '体重', value: '25g', recordedAt },
  ], 'pet-a');
  assert.deepEqual(history.get(today).map(log => [log.id, log.time, log.amount]), [['own', '10:15', '4.5 g']]);
  const changes = [{ from: today, plan }];
  const february = calendarMonth('2024-02', today, today, changes, history);
  assert.equal(february.length % 7, 0);
  const leapDay = february.find(day => day.date === today);
  assert.ok(leapDay.today && leapDay.selected);
  assert.equal(leapDay.status, 'recorded');
  assert.equal(changeMonth('2024-12', 1), '2025-01');
  const march = calendarMonth(changeMonth('2024-02', 1), today, '2024-03-01', changes, history);
  assert.equal(march.find(day => day.date === '2024-03-02').status, 'planned');
  assert.equal(march.find(day => day.date === '2024-03-01').status, '');
  assert.equal(planPortion(plan, { grams: 25, displayValue: '25', time: today }).portion, '4.5 g');
  assert.equal(planPortion(plan, { grams: 26.2, displayValue: '26.2', time: today }).portion, '4.7 g');
  assert.equal(planPortion(plan, null).portion, '');
});

test('past plans survive changes and stops and only covered dates become backfill tasks', () => {
  const { calendarMonth, planOnDate, feedingCoverage, feedingHistory, readPlanHistory, savePlan } = require(path.join(root, 'utils/feeding-plan.js'));
  const oldPlan = { start: '2024-02-27', interval: '2', mode: 'grams', amount: '5' };
  const newPlan = { start: '2024-02-27', interval: '1', mode: 'ratio', amount: '18' };
  wx.setStorageSync('petscape_feeding_plan_v1:demo:pet-b', oldPlan);
  assert.deepEqual(readPlanHistory('pet-b'), [{ from: oldPlan.start, plan: oldPlan }]);
  savePlan('pet-b', newPlan, '2024-03-01');
  savePlan('pet-b', null, '2024-03-02');
  const revisions = readPlanHistory('pet-b');
  assert.deepEqual(planOnDate(revisions, '2024-02-29'), oldPlan);
  assert.deepEqual(planOnDate(revisions, '2024-03-01'), newPlan);
  assert.equal(planOnDate(revisions, '2024-03-02'), null);
  assert.equal(planOnDate(revisions, '2024-02-28'), null);
  assert.equal(planOnDate(revisions, '2024-03-03'), null);

  const today = '2024-03-02';
  const date = '2024-02-29';
  const mockLogs = Array.from({ length: 100 }, () => ({ petId: 'pet-b', kind: '换水', recordedAt: new Date('2024-03-01T10:00:00').toISOString() }));
  const day = (logs, coveredFrom) => calendarMonth('2024-02', today, date, revisions, feedingHistory(logs, 'pet-b'), coveredFrom)
    .find(entry => entry.date === date);
  assert.equal(day([], feedingCoverage([], 'pet-b')).status, 'backfill');
  assert.equal(day([], null).status, 'unknown');
  assert.equal(day(mockLogs, feedingCoverage(mockLogs, 'pet-b')).status, 'unknown');
  const feeding = { id: 'fed', petId: 'pet-b', kind: '喂食', value: '5g', recordedAt: new Date(date + 'T18:00:00').toISOString() };
  assert.equal(day([feeding], '2024-03-01').status, 'recorded');
  assert.equal(day([{ ...feeding, petId: 'pet-a' }], '').status, 'backfill');
  assert.equal(feedingCoverage(mockLogs, 'pet-b'), '2024-03-02', 'the last available day may only be partly covered');
});

test('feeding plan is scoped to the selected pet and returns to the original day after a real-entry save', async () => {
  const { savePlan, readPlanHistory } = require(path.join(root, 'utils/feeding-plan.js'));
  const readPlan = (id) => readPlanHistory(id).at(-1)?.plan || null;
  const home = page('home');
  home.setData({ pet: carePets[1], loading: false });
  home.openFeedingPlan();
  assert.deepEqual(navigation, ['navigateTo', '/pages/feeding-plan/index?petId=pet-b']);

  const date = '2024-02-29';
  const homeLogs = [{ id: 'weight-b', petId: 'pet-b', kind: '体重', value: '26.2g', recordedAt: '2024-02-28T12:00:00Z' }];
  const listCareLogs = async ({ petId }) => ({ logs: homeLogs.filter(log => log.petId === petId) });
  const overview = page('feeding-plan', { getPet: async id => carePets.find(pet => pet.id === id), listCareLogs });
  overview.onLoad({ petId: 'pet-b' });
  await overview.onShow();
  overview.openSettings();
  assert.equal(overview.data.form.interval, '');
  overview.onInterval({ detail: { value: '6' } });
  overview.onPortionMode({ currentTarget: { dataset: { mode: 'ratio' } } });
  overview.onAmount({ detail: { value: '18' } });
  assert.equal(overview.data.draftPortion, '4.7 g');
  overview.saveSettings();
  assert.equal(readPlan('pet-b').interval, '6');
  assert.equal(readPlan('pet-a'), null);
  app.globalData.mockMode = false;
  assert.equal(readPlan('pet-b'), null);
  savePlan('pet-b', { ...overview.data.plan, interval: '12' });
  app.globalData.mockMode = true;
  assert.equal(readPlan('pet-b').interval, '6');

  overview.setData({ selected: date, month: '2024-02' });
  overview.renderCalendar();
  overview.openFeedingRecord();
  assert.deepEqual(navigation, ['navigateTo', '/pages/care-log/index?petId=pet-b&kind=feeding&date=2024-02-29']);
  const care = page('care-log', { ...careApi, listCareLogs, createCareLog: async log => homeLogs.push({ id: 'saved', ...log }) });
  care.onLoad({ petId: 'pet-b', kind: 'feeding', date });
  await care.onShow();
  assert.equal(care.data.selectedPetId, 'pet-b');
  assert.equal(care.data.recordDate, date);
  assert.equal(care.data.recordTime, '');
  assert.equal(care.data.amount, '');
  care.setData({ note: '实际份数' });
  await care.submit();
  assert.equal(homeLogs.length, 1);
  care.onRecordTime({ detail: { value: '17:30' } });
  let wentBack = false;
  wx.navigateBack = () => { wentBack = true; };
  await care.submit();
  assert.ok(wentBack);
  assert.equal(homeLogs[1].value, null);
  assert.equal(homeLogs[1].recordedAt, new Date(date + 'T17:30:00').toISOString());
  await overview.onShow();
  assert.equal(overview.data.selected, date);
  assert.equal(overview.data.dayLogs[0].note, '实际份数');
  assert.equal(overview.data.days.find(day => day.date === date).status, 'recorded');

  const missing = page('care-log', careApi);
  missing.onLoad({ petId: 'missing-pet', kind: 'feeding', date });
  await missing.onShow();
  assert.match(missing.data.error, /不可用/);
  assert.equal(missing.data.composerOpen, false);
});

test('care selection follows the same pet after list reorder and clears drafts if that pet disappears', async () => {
  let pets = carePets;
  const care = page('care-log', { ...careApi, listPets: async () => ({ pets }) });
  await care.onShow();
  await care.onPetChange({ detail: { value: '1' } });
  care.setData({ note: '团子的记录', value: '320g', reminderTitle: '团子饮水' });
  pets = [carePets[1], carePets[0]];
  await care.loadData();
  assert.equal(care.data.pets[care.data.petIndex].id, 'pet-b');
  assert.equal(care.data.note, '团子的记录');
  pets = [carePets[0]];
  await care.loadData();
  assert.equal(care.data.pets[care.data.petIndex].id, 'pet-a');
  for (const field of ['note', 'value', 'reminderTitle']) assert.equal(care.data[field], '', field);
});

test('switching pets cannot carry an unfinished care or reminder draft to another pet', async () => {
  const care = page('care-log', careApi);
  await care.onShow();
  care.setData({ note: '米粒的记录', value: '200g', reminderTitle: '米粒饮水' });
  await care.onPetChange({ detail: { value: '1' } });
  for (const field of ['note', 'value', 'reminderTitle']) assert.equal(care.data[field], '', field);
  care.onNoteInput({ detail: { value: '团子的记录' } });
  await care.onPetChange({ detail: { value: '0' } });
  assert.equal(care.data.note, '米粒的记录'); assert.equal(care.data.reminderTitle, '米粒饮水');
});

test('outdated pet-list responses cannot start care requests or overwrite the latest selection', async () => {
  const old = deferred(); let reads = 0; const requested = [];
  const care = page('care-log', { ...careApi,
    listPets: () => ++reads === 1 ? old.promise : Promise.resolve({ pets: [carePets[1]] }),
    listCareLogs: async ({ petId }) => { requested.push(petId); return { logs: [{ id: 'log-b', petId, recordedAt: new Date().toISOString() }] }; },
  });
  const first = care.onShow();
  await care.loadData();
  old.resolve({ pets: [carePets[0]] }); await first;
  assert.equal(care.data.pets[care.data.petIndex].id, 'pet-b');
  assert.equal(care.data.logs[0].petId, 'pet-b');
  assert.deepEqual(requested, ['pet-b']);
});

test('care save keeps its pet fixed, ignores edits and duplicate actions until refresh finishes', async () => {
  const pending = deferred(); const writes = []; let reminders = 0;
  const care = page('care-log', { ...careApi,
    createCareLog: async (data) => { writes.push(data); await pending.promise; },
    createCareReminder: async () => { reminders += 1; },
  });
  await care.onShow();
  care.setData({ note: '米粒的记录', reminderTitle: '饮水' });
  const first = care.submit();
  await care.onPetChange({ detail: { value: '1' } });
  care.onNoteInput({ detail: { value: '新记录' } });
  const duplicate = care.submit(); const otherAction = care.addReminder();
  pending.resolve(); await Promise.all([first, duplicate, otherAction]);
  assert.equal(writes.length, 1); assert.equal(reminders, 0);
  assert.equal(writes[0].petId, 'pet-a'); assert.equal(writes[0].note, '米粒的记录');
  assert.equal(care.data.pets[care.data.petIndex].id, 'pet-a');
});

test('failed care reads clear stale lists, block writes and recover on explicit retry', async () => {
  let fail = false; let writes = 0;
  const care = page('care-log', { ...careApi,
    listCareLogs: async () => { if (fail) throw new Error('offline'); return { logs: [{ id: 'old', recordedAt: new Date().toISOString() }] }; },
    listCareReminders: async () => ({ reminders: [{ id: 'old-reminder', title: '饮水', dueAt: new Date().toISOString() }] }),
    createCareLog: async () => { writes += 1; },
  });
  await care.onShow(); fail = true;
  await care.loadData();
  assert.ok(care.data.error); assert.deepEqual(care.data.logs, []); assert.deepEqual(care.data.reminders, []);
  await care.submit(); assert.equal(writes, 0);
  fail = false; await care.loadData();
  assert.equal(care.data.error, ''); assert.equal(care.data.logs[0].id, 'old');
});

test('a lost care save response preserves the draft and verifies the created row without another write', async () => {
  let tries = 0;
  const logs = [];
  const care = page('care-log', { ...careApi, listCareLogs: async () => ({ logs }),
    createCareLog: async payload => { tries++; logs.push({ id: 'committed', ...payload }); throw new Error('offline'); } });
  await care.onShow(); care.openComposer(); care.onNoteInput({ detail: { value: '观察记录' } });
  await care.submit(); assert.equal(care.data.note, '观察记录'); assert.equal(care.data.submitting, false);
  await care.submit(); assert.equal(tries, 1);
  assert.equal(care.data.saveCheck, 'pending');
  await care.checkSaveResult();
  assert.equal(tries, 1);
  assert.equal(care.data.note, '');
  assert.equal(care.data.composerOpen, false);
  care.openPets(); assert.deepEqual(navigation, ['switchTab', '/pages/pet/index']);
});

test('care reconciliation never mistakes a pre-existing identical record for a new one', async () => {
  const writes = [];
  const recordedAt = '2024-06-01T04:30:00Z';
  const logs = [{ id: 'existing', petId: 'pet-a', kind: '喂食', note: '主粮', value: null, recordedAt }];
  const care = page('care-log', { ...careApi, listCareLogs: async () => ({ logs }),
    createCareLog: async payload => { writes.push(payload); throw new Error('offline'); } });
  await care.onShow();
  care.openComposer();
  care.onNoteInput({ detail: { value: '主粮' } });
  care.recordTimestamp = () => recordedAt;
  await care.submit();
  await care.checkSaveResult();
  assert.equal(care.data.saveCheck, 'missing');
  assert.equal(care.data.note, '主粮');
  assert.equal(writes.length, 1);
  logs.push({ id: 'late', ...writes[0] });
  let modal;
  wx.showModal = options => { modal = options; };
  care.retryCareSave();
  await modal.success({ confirm: true });
  assert.equal(writes.length, 1);
  assert.equal(care.data.saveCheck, '');
});

test('detail weight and feeding shortcuts preselect the requested pet and numeric form', async () => {
  const detail = page('pet-detail');
  detail.setData({ pet: carePets[1] });
  for (const [link, kind] of [['weight', '体重'], ['feeding', '喂食']]) {
    detail.openCare({ currentTarget: { dataset: { quick: link } } });
    assert.deepEqual(navigation, ['navigateTo', '/pages/care-log/index?petId=pet-b&quick=' + link]);
    const care = page('care-log', careApi);
    care.onLoad({ petId: 'pet-b', quick: link });
    await care.onShow();
    assert.equal(care.data.selectedPetId, 'pet-b');
    assert.equal(care.data.composerOpen, true);
    assert.equal(care.recordKind(), kind);
    assert.equal(care.data.amount, '');
  }
});

test('home gathers care across three pets and opens the matching reminder or dated feeding form', async () => {
  const { formatDateTime } = require(path.join(root, 'utils/format.js'));
  const { previousDate, savePlan } = require(path.join(root, 'utils/feeding-plan.js'));
  const today = formatDateTime(Date.now()).slice(0, 10);
  const yesterday = previousDate(today);
  const pets = [...carePets, { id: 'pet-c', name: '豆豆' }];
  savePlan('pet-b', { start: today, interval: '6', mode: 'none', amount: '' }, today);
  savePlan('pet-c', { start: yesterday, interval: '6', mode: 'none', amount: '' }, yesterday);
  const stamp = new Date(yesterday + 'T08:30:00').toISOString();
  const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  const reminders = [
    { id: 'own', petId: 'pet-a', title: '换清水', dueAt: stamp },
    { id: 'done', petId: 'pet-b', title: '已经完成', dueAt: stamp, completedAt: stamp },
    { id: 'future', petId: 'pet-a', title: '明天处理', dueAt: tomorrow },
    { id: 'foreign', petId: 'other', title: '另一账号', dueAt: stamp },
  ];
  const logs = [];
  const listPets = async () => ({ pets });
  const listCareLogs = async ({ petId }) => ({ logs: logs.filter(log => log.petId === petId) });
  const reminderQueries = [];
  const listCareReminders = async query => {
    reminderQueries.push(query);
    return { reminders: reminders.filter(item => !query.petId || item.petId === query.petId) };
  };
  const home = page('home', { listPets, listCareLogs, listCareReminders });
  await home.loadSummary();
  assert.equal(home.data.selectedPetId, 'pet-a');
  assert.deepEqual(reminderQueries, [{ limit: 100 }]);
  assert.deepEqual(home.data.todayCareItems.map(item => [item.petName, item.action]), [
    ['团子', '记喂食'], ['豆豆', '补记喂食'], ['米粒', '看提醒'],
  ]);

  const open = id => home.openTodayCare({ currentTarget: { dataset: { id } } });
  open('reminder:own');
  assert.deepEqual(navigation, ['navigateTo', '/pages/care-log/index?petId=pet-a&section=reminders&reminderId=own']);
  const reminderPage = page('care-log', { listPets, listCareLogs, listCareReminders });
  const applyData = reminderPage.setData;
  reminderPage.setData = function (data, callback) { applyData.call(this, data); callback?.(); };
  let target;
  wx.pageScrollTo = ({ selector }) => { target = selector; };
  reminderPage.onLoad({ petId: 'pet-a', section: 'reminders', reminderId: 'own' });
  await reminderPage.onShow();
  assert.equal(target, '#care-target-reminder');

  home.openingPetPage = false;
  open('feeding:pet-c:' + yesterday);
  assert.deepEqual(navigation, ['navigateTo', '/pages/care-log/index?petId=pet-c&kind=feeding&date=' + yesterday]);
  const care = page('care-log', { listPets, listCareLogs, listCareReminders,
    createCareLog: async entry => { logs.push({ id: 'backfill', ...entry }); } });
  care.onLoad({ petId: 'pet-c', kind: 'feeding', date: yesterday });
  await care.onShow();
  assert.equal(care.data.selectedPetId, 'pet-c');
  assert.equal(care.data.recordDate, yesterday);
  assert.equal(care.data.recordTime, '');
  care.onQuantityInput({ detail: { value: '5.2' } });
  care.onRecordTime({ detail: { value: '14:10' } });
  await care.submit();
  const [saved] = logs;
  assert.deepEqual([saved.petId, saved.kind, saved.value, saved.recordedAt],
    ['pet-c', '喂食', '5.2g', new Date(yesterday + 'T14:10:00').toISOString()]);
  await home.onShow();
  assert.deepEqual(home.data.todayCareItems.map(item => item.petId), ['pet-b', 'pet-a']);

  await home.selectPet({ currentTarget: { dataset: { id: 'pet-b' } } });
  assert.deepEqual(home.data.todayCareItems.map(item => item.petId), ['pet-b', 'pet-a']);
  assert.equal(reminderQueries.filter(query => !query.petId).length, 2);
});

test('home care reloads ignore stale tasks and a failed feed read keeps verified reminders', async () => {
  const { formatDateTime } = require(path.join(root, 'utils/format.js'));
  const { savePlan } = require(path.join(root, 'utils/feeding-plan.js'));
  const today = formatDateTime(Date.now()).slice(0, 10);
  const pending = deferred();
  const stamp = new Date().toISOString();
  let reads = 0;
  savePlan('pet-b', { start: today, interval: '1', mode: 'none', amount: '' }, today);
  const home = page('home', { ...careApi,
    listCareLogs: async ({ petId }) => {
      if (petId === 'pet-b') throw Error('unavailable');
      return { logs: [] };
    },
    listCareReminders: async () => ++reads === 1 ? pending.promise
      : { reminders: [{ id: 'verified', petId: 'pet-b', title: '换水', dueAt: stamp }] },
  });
  const first = home.loadSummary();
  await Promise.resolve();
  await home.loadSummary();
  assert.equal(home.data.todayCareError, true);
  assert.equal(home.data.todayCareLoading, false);
  pending.resolve({ reminders: [{ id: 'stale', petId: 'pet-a', title: '旧提醒', dueAt: stamp }] });
  await first;
  assert.deepEqual(home.data.todayCareItems.map(item => item.id), ['reminder:verified']);
});

test('reminder creation keeps the pet and draft fixed while pending and blocks other mutations', async () => {
  const pending = deferred(); const writes = []; let completions = 0;
  const care = page('care-log', { ...careApi,
    createCareReminder: async (data) => { writes.push(data); await pending.promise; },
    completeCareReminder: async () => { completions += 1; },
  });
  await care.onShow(); care.setData({ reminderTitle: '米粒饮水' });
  const first = care.addReminder();
  await care.onPetChange({ detail: { value: '1' } });
  care.onReminderTitle({ detail: { value: '另一只宠物' } });
  const duplicate = care.addReminder(); const completion = care.completeReminder({ currentTarget: { dataset: { id: 'old-reminder' } } });
  pending.resolve(); await Promise.all([first, duplicate, completion]);
  assert.equal(writes.length, 1); assert.equal(completions, 0);
  assert.equal(writes[0].petId, 'pet-a'); assert.equal(writes[0].title, '米粒饮水');
  assert.equal(care.data.pets[care.data.petIndex].id, 'pet-a'); assert.equal(care.data.reminding, false);
});

test('completion ignores reminders outside the visible list and already completed items', async () => {
  let completions = 0;
  const care = page('care-log', { ...careApi,
    listCareReminders: async () => ({ reminders: [{ id: 'done', petId: 'pet-a', completedAt: new Date().toISOString() }] }),
    completeCareReminder: async () => { completions += 1; },
  });
  await care.onShow();
  for (const id of ['not-visible', 'done']) await care.completeReminder({ currentTarget: { dataset: { id } } });
  assert.equal(completions, 0);
});

test('service filters keep the latest response when an older success or failure arrives last', async () => {
  for (const fails of [false, true]) {
    const old = deferred(); let reads = 0;
    const services = page('services', { listServiceProviders: () => ++reads === 1 ? old.promise : Promise.resolve({ providers: [{ id: 'new', serviceType: '护理' }] }) });
    const first = services.loadProviders();
    await services.onTypeChange({ detail: { value: '2' } });
    if (fails) old.reject(new Error('offline')); else old.resolve({ providers: [{ id: 'old' }] });
    await first;
    assert.equal(services.data.typeIndex, 2); assert.equal(services.data.providers[0].id, 'new');
    assert.equal(services.data.error, ''); assert.equal(services.data.loading, false);
  }
});


test('home and pet list distinguish a failed read from an empty account and recover on retry', async () => {
  for (const name of ['home', 'pet']) {
    let failed = true;
    const view = page(name, { listPets: async () => {
      if (failed) throw new Error('network unavailable');
      return { pets: [] };
    } });
    const load = name === 'home' ? 'loadSummary' : 'loadPets';
    if (name === 'home') view.data.pet = { id: 'stale' };
    else view.data.pets = [{ id: 'stale' }];
    await view[load]();
    assert.equal(view.data.loading, false);
    assert.match(view.data.loadError, /重试/);
    assert.equal(name === 'home' ? view.data.pet : view.data.pets.length, name === 'home' ? null : 0);
    failed = false;
    await view[load]();
    assert.equal(view.data.loadError, '');
    assert.equal(view.data.loading, false);
    assert.equal(name === 'home' ? view.data.pet : view.data.pets.length, name === 'home' ? null : 0);
  }
});

test('home and pet list display a login retry message for an unauthorized read', async () => {
  for (const name of ['home', 'pet']) {
    const view = page(name, { listPets: async () => { throw { statusCode: 401 }; } });
    await view[name === 'home' ? 'loadSummary' : 'loadPets']();
    assert.match(view.data.loadError, /登录/);
  }
});

test('release mock mode is controlled by project config despite a stale local toggle', () => {
  let definition;
  vm.runInNewContext(fs.readFileSync(path.join(root, 'app.js'), 'utf8'), {
    App: (value) => { definition = value; },
    wx: { getStorageSync: () => true },
    require: (id) => id === './utils/config' ? { mockMode: false }
      : id === './utils/onboarding' ? { isHomeEntry: () => false, hasCompleted: () => false } : { track() {} },
  });
  definition.onLaunch();
  assert.equal(definition.globalData.mockMode, false);
});

test('home restores reading in real mode when opening onboarding fails', async () => {
  const home = page('home', { listPets: async () => ({ pets: [] }) });
  app.globalData.mockMode = false;
  let restore; app.openOnboarding = callback => { restore = callback; return true; };
  try {
    home.onShow(); assert.equal(home.data.mockMode, false);
    await restore(); assert.equal(home.data.loading, false);
  } finally { delete app.openOnboarding; }
});

test('pet pages expose categorized diagnostics without private native errors and clear them on recovery', async () => {
  for (const name of ['home', 'pet']) {
    let failed = true;
    const view = page(name, { listPets: async () => {
      if (failed) throw { stage: 'session-exchange', errMsg: 'request:fail url not in domain list private-code' };
      return { pets: [] };
    } });
    const load = name === 'home' ? 'loadSummary' : 'loadPets';
    await view[load]();
    assert.match(view.data.loadErrorTitle, /域名/);
    assert.match(view.data.loadErrorDetail, /DOMAIN_NOT_ALLOWED.*建立会话/);
    assert.equal(JSON.stringify(view.data).includes('private-code'), false);
    failed = false;
    await view[load]();
    assert.equal(view.data.loadErrorDetail, '');
    assert.equal(view.data.loadErrorTitle, '');
  }
});

test('home switches pets by ID, restores their own drafts and keeps selection after reorder', async () => {
  let pets = carePets;
  const home = page('home', { ...careApi, listPets: async () => ({ pets }) });
  await home.loadSummary();
  home.openWeightModal();
  home.onWeightInput({ detail: { value: '320' } });
  home.closeModal();
  await home.selectPet({ currentTarget: { dataset: { id: 'pet-b' } } });
  assert.equal(home.data.weightInput, '');
  home.openWeightModal();
  home.onWeightUnit({ currentTarget: { dataset: { unit: 'kg' } } });
  home.onWeightInput({ detail: { value: '0.7' } });
  home.closeModal();
  pets = [carePets[1], carePets[0]];
  await home.loadSummary();
  assert.equal(home.data.pet.id, 'pet-b');
  assert.equal(home.data.weightInput, '0.7');
  assert.equal(home.data.weightUnit, 'kg');
  await home.selectPet({ currentTarget: { dataset: { id: 'pet-a' } } });
  assert.equal(home.data.weightInput, '320');
  assert.equal(home.data.weightUnit, 'g');
});

test('home ignores stale pet and weight responses including late failures', async () => {
  for (const fail of [false, true]) {
    const old = deferred();
    const home = page('home', { ...careApi, listCareLogs: ({ petId }) => petId === 'pet-a' ? old.promise : Promise.resolve({ logs: [
      { id: 'b', petId, kind: '体重', value: '0.72 kg', recordedAt: '2026-11-15T01:00:00Z' },
    ] }) });
    const initial = home.loadSummary();
    await Promise.resolve();
    await home.selectPet({ currentTarget: { dataset: { id: 'pet-b' } } });
    if (fail) old.reject(new Error('private-error')); else old.resolve({ logs: [
      { id: 'a', petId: 'pet-a', kind: '体重', value: '320g', recordedAt: '2026-11-15T01:00:00Z' },
    ] });
    await initial;
    assert.equal(home.data.pet.id, 'pet-b');
    assert.equal(home.data.weightChart.latest.grams, 720);
    assert.equal(home.data.weightError, '');
  }
  const oldPets = deferred(); let calls = 0;
  const home = page('home', { ...careApi, listPets: () => ++calls === 1 ? oldPets.promise : Promise.resolve({ pets: [carePets[1]] }) });
  const initial = home.loadSummary(); await home.loadSummary();
  oldPets.resolve({ pets: [carePets[0]] }); await initial;
  assert.equal(home.data.pet.id, 'pet-b');
});

test('home weight save normalizes units, blocks double taps and holds selection until refresh ends', async () => {
  const save = deferred(); const refresh = deferred(); const writes = []; let reads = 0;
  const home = page('home', { ...careApi,
    createCareLog: async (payload) => { writes.push(payload); await save.promise; },
    listCareLogs: async () => ++reads === 1 ? { logs: [] } : refresh.promise,
  });
  await home.loadSummary(); home.openWeightModal(); home.onWeightInput({ detail: { value: '325' } });
  home.onWeightUnit({ currentTarget: { dataset: { unit: 'kg' } } });
  assert.equal(home.data.weightInput, '325');
  assert.equal(home.data.weightUnit, 'g');
  const first = home.saveWeight();
  await home.selectPet({ currentTarget: { dataset: { id: 'pet-b' } } });
  home.onWeightInput({ detail: { value: '999' } }); await home.saveWeight();
  save.resolve(); await Promise.resolve(); await Promise.resolve();
  assert.equal(home.data.weightSaving, true);
  assert.equal(home.data.pet.id, 'pet-a');
  refresh.resolve({ logs: [] }); await first;
  assert.equal(writes.length, 1); assert.equal(writes[0].petId, 'pet-a');
  assert.equal(writes[0].kind, '体重'); assert.equal(writes[0].value, '325g');
  assert.equal(home.data.weightInput, ''); assert.equal(home.data.weightSaving, false);
});

test('home weight history filters foreign, malformed and unitless records and orders by measurement time', async () => {
  const home = page('home', { ...careApi, listCareLogs: async () => ({ logs: [
    { id: 'new', petId: 'pet-a', kind: '体重', value: '0.325kg', recordedAt: '2026-11-16T00:00:00Z' },
    { id: 'old', petId: 'pet-a', kind: '体重', value: '320 克', recordedAt: '2026-11-15T00:00:00Z' },
    { id: 'other', petId: 'pet-b', kind: '体重', value: '900g', recordedAt: '2026-11-17T00:00:00Z' },
    ...['320', '-2g', '0g', '20mg', 'private-value', 'Infinityg'].map((value) => ({ petId: 'pet-a', kind: '体重', value, recordedAt: '2026-11-17T00:00:00Z' })),
    { petId: 'pet-a', kind: '喂食', value: '999g', recordedAt: '2026-11-18T00:00:00Z' },
  ] }) });
  await home.loadSummary();
  assert.equal(home.data.weightChart.latest.grams, 325);
  assert.equal(home.data.weightChart.change, '+5 g');
  assert.deepEqual(home.data.weightChart.history.map((x) => x.id), ['old', 'new']);
});

test('home invalid weight never writes and refreshing the chart cannot unlock an uncertain save', async () => {
  let writes = 0;
  const home = page('home', { ...careApi, createCareLog: async () => { writes++; throw { statusCode: 502 }; } });
  await home.loadSummary();
  home.openWeightModal();
  for (const value of ['', '0', '-1', '1e3', 'NaN', '1.12']) {
    home.onWeightInput({ detail: { value } }); await home.saveWeight();
  }
  assert.equal(writes, 0);
  home.onWeightInput({ detail: { value: '320' } }); await home.saveWeight(); await home.saveWeight();
  assert.equal(writes, 1); assert.equal(home.data.weightInput, '320');
  assert.equal(home.data.saveCheck, 'pending');
  await home.loadWeights(); await home.saveWeight();
  assert.equal(home.data.saveCheck, 'pending'); assert.equal(writes, 1);
  await home.checkHomeSave(); assert.equal(home.data.saveCheck, 'missing');
});

test('home records the selected local date and time and rejects future or invalid times', async () => {
  const writes = [];
  const home = page('home', { ...careApi, createCareLog: async payload => { writes.push(payload); } });
  await home.loadSummary();
  home.openWeightModal();
  home.onWeightInput({ detail: { value: '321.5' } });
  home.toggleRecordTime();
  home.onHomeRecordDate({ detail: { value: '2099-12-03' } });
  home.onHomeRecordTime({ detail: { value: '08:15' } });
  await home.saveWeight();
  assert.equal(writes.length, 0); assert.match(home.data.timeError, /有效/);
  home.onHomeRecordDate({ detail: { value: '2024-02-31' } });
  await home.saveWeight();
  assert.equal(writes.length, 0);
  home.onHomeRecordDate({ detail: { value: '2024-02-29' } });
  home.closeModal();
  await home.selectPet({ currentTarget: { dataset: { id: 'pet-b' } } });
  home.openWeightModal();
  assert.equal(home.data.recordDate, ''); home.closeModal();
  await home.selectPet({ currentTarget: { dataset: { id: 'pet-a' } } });
  home.openWeightModal();
  assert.equal(home.data.recordDate, '2024-02-29');
  await home.saveWeight();
  assert.equal(writes[0].recordedAt, new Date('2024-02-29T08:15:00').toISOString());
  assert.equal(writes[0].value, '321.5g');
});

test('home reconciles a committed feeding after a missing response without sending it twice', async () => {
  const logs = [];
  const writes = [];
  const home = page('home', { ...careApi, listCareLogs: async () => ({ logs }),
    createCareLog: async payload => { writes.push(payload); logs.push({ id: 'saved', ...payload }); throw { statusCode: 502 }; } });
  await home.loadSummary(); home.openCareModal({ currentTarget: { dataset: { kind: '喂食' } } });
  home.onFeedingGrams({ detail: { value: '5.2' } });
  await home.saveCareRecord(); await home.saveCareRecord();
  await home.checkHomeSave();
  assert.equal(writes.length, 1);
  assert.equal(home.data.activeModal, '');
  assert.match(home.data.recordNotice, /喂食已保存/);
  assert.equal(home.data.latestFeeding.id, 'saved');
});

test('home retries the exact dated submission only after a fresh check and explicit confirmation', async () => {
  const writes = [];
  let modal;
  wx.showModal = options => { modal = options; };
  const home = page('home', { ...careApi, createCareLog: async payload => {
    writes.push(payload);
    if (writes.length === 1) throw { statusCode: 502 };
  } });
  await home.loadSummary();
  home.openCareModal({ currentTarget: { dataset: { kind: '喂食' } } });
  home.toggleRecordTime();
  home.onHomeRecordDate({ detail: { value: '2024-02-29' } });
  home.onHomeRecordTime({ detail: { value: '08:15' } });
  home.onFeedingGrams({ detail: { value: '5.2' } });
  await home.saveCareRecord();
  await home.checkHomeSave();
  home.onHomeRecordTime({ detail: { value: '16:15' } });
  home.retryHomeSave();
  await modal.success({ confirm: false });
  assert.equal(writes.length, 1);
  home.retryHomeSave();
  await modal.success({ confirm: true });
  assert.deepEqual(writes, [writes[0], writes[0]]);
  assert.equal(writes[1].recordedAt, new Date('2024-02-29T08:15:00').toISOString());
});

test('home read failure clears stale weights and a successful save stays successful when only refresh fails', async () => {
  let failed = false;
  const home = page('home', { ...careApi, listCareLogs: async () => {
    if (failed) throw { statusCode: 503 };
    return { logs: [{ id: 'old', petId: 'pet-a', kind: '体重', value: '320g', recordedAt: '2026-11-15T00:00:00Z' }] };
  }, createCareLog: async () => { failed = true; } });
  await home.loadSummary(); home.openWeightModal(); home.onWeightInput({ detail: { value: '325' } });
  await home.saveWeight();
  assert.equal(home.data.weightInput, ''); assert.match(home.data.weightNotice, /已保存/);
  assert.ok(home.data.weightError); assert.deepEqual(home.data.weightChart.history, []);
  assert.equal(home.data.weightChart.latest, null); assert.equal(home.data.weightSaving, false);
});

test('home uses existing cover photos and falls back to species art without breaking other pets', async () => {
  const home = page('home', { ...careApi, listPets: async () => ({ pets: [
    { ...carePets[0], speciesCode: 'rat', coverUrl: 'https://images.example.test/pet-a' },
    { ...carePets[1], speciesCode: 'other' },
  ] }) });
  await home.loadSummary();
  assert.equal(home.data.pet.avatarUrl, 'https://images.example.test/pet-a');
  home.onAvatarError({ currentTarget: { dataset: { id: 'pet-a' } } });
  assert.equal(home.data.pet.avatarUrl, '/assets/species-rat.png');
  home.onAvatarError({ currentTarget: { dataset: { id: 'pet-a' } } });
  assert.equal(home.data.pet.avatarUrl, '');
  assert.equal(home.data.pets[1].avatarUrl, '');
});

test('home carousel follows pet identity after swipes, list reorder and pet deletion', async () => {
  let pets = carePets;
  const home = page('home', { ...careApi, listPets: async () => ({ pets }) });
  await home.loadSummary();
  assert.equal(home.data.petIndex, 0);
  await home.onPetSwipe({ detail: { current: 1, source: 'touch' } });
  assert.equal(home.data.selectedPetId, 'pet-b'); assert.equal(home.data.petIndex, 1);
  pets = [carePets[1], carePets[0]]; await home.loadSummary();
  assert.equal(home.data.selectedPetId, 'pet-b'); assert.equal(home.data.petIndex, 0);
  for (const current of [-1, 2, 0.5, '1']) await home.onPetSwipe({ detail: { current } });
  assert.equal(home.data.selectedPetId, 'pet-b');
  pets = [carePets[0]]; await home.loadSummary();
  assert.equal(home.data.selectedPetId, 'pet-a'); assert.equal(home.data.petIndex, 0);
  pets = []; await home.loadSummary();
  assert.equal(home.data.pet, null); assert.equal(home.data.petIndex, 0);
  await home.onPetSwipe({ detail: { current: 0 } });
  assert.equal(home.data.selectedPetId, '');
});

test('home keeps the same pet and chart visible while returning from detail refreshes', async () => {
  const petRefresh = deferred();
  const recordRefresh = deferred();
  let petReads = 0;
  let recordReads = 0;
  const weight = (petId, grams) => ({ id: petId, petId, kind: '体重', value: `${grams}g`, recordedAt: '2026-11-16T00:00:00Z' });
  const home = page('home', { ...careApi,
    listPets: async () => ++petReads === 1 ? { pets: carePets } : petRefresh.promise,
    listCareLogs: async ({ petId }) => ++recordReads === 3 ? recordRefresh.promise : { logs: [weight(petId, 320)] },
  });
  await home.onShow();
  await home.onPetSwipe({ detail: { current: 1, source: 'touch' } });
  const returning = home.onShow();
  assert.equal(home.data.pet.id, 'pet-b');
  assert.equal(home.data.petIndex, 1);
  assert.equal(home.data.weightChart.latest.grams, 320);
  home.openWeightModal();
  assert.equal(home.data.activeModal, '');
  petRefresh.resolve({ pets: carePets });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(home.data.weightLoading, true);
  assert.equal(home.data.weightChart.latest.grams, 320);
  recordRefresh.resolve({ logs: [weight('pet-b', 335)] });
  await returning;
  assert.equal(home.data.weightChart.latest.grams, 335);
});

test('home cancels a slide on hide and debounces detail and history until navigation settles', async () => {
  const home = page('home', careApi);
  const routes = [];
  wx.navigateTo = options => routes.push(options);
  await home.onShow();
  const tap = id => home.onPetAvatarTap({ currentTarget: { dataset: { id } } });
  tap('pet-b');
  home.onHide();
  await home.finishPetSlide();
  assert.equal(home.data.petSliding, false);
  assert.equal(home.data.selectedPetId, 'pet-a');
  tap('pet-a');
  tap('pet-a');
  home.openCare();
  assert.deepEqual(routes.map(route => route.url), ['/pages/pet-detail/index?id=pet-a']);
  routes[0].fail();
  home.openCare();
  home.openCare();
  assert.equal(routes[1].url, '/pages/care-log/index?petId=pet-a');
  assert.equal(routes.length, 2);
  await home.onShow();
  tap('pet-a');
  assert.equal(routes[2].url, '/pages/pet-detail/index?id=pet-a');
});

test('home carousel ignores late weights and cannot swipe or open a profile during a pending save', async () => {
  const old = deferred(); let reads = 0;
  const saving = deferred(); let writes = 0;
  const home = page('home', { ...careApi,
    listCareLogs: async ({ petId }) => ++reads === 1 ? old.promise : { logs: [{ id: 'latest', petId, kind: '体重', value: '720g', recordedAt: '2026-11-16T00:00:00Z' }] },
    createCareLog: async () => { writes++; await saving.promise; },
  });
  const initial = home.loadSummary(); await Promise.resolve();
  await home.onPetSwipe({ detail: { current: 1, source: 'touch' } });
  old.resolve({ logs: [] }); await initial;
  assert.equal(home.data.weightChart.latest.grams, 720);
  home.openWeightModal();
  home.onWeightInput({ detail: { value: '725' } });
  const write = home.saveWeight();
  await home.onPetSwipe({ detail: { current: 0, source: 'touch' } });
  let opens = 0; wx.navigateTo = () => { opens++; };
  home.onPetAvatarTap({ currentTarget: { dataset: { id: 'pet-a' } } });
  await home.saveWeight();
  assert.equal(home.data.petIndex, 1); assert.equal(home.data.pet.id, 'pet-b'); assert.equal(opens, 0);
  saving.resolve(); await write;
  assert.equal(writes, 1); assert.equal(home.data.petIndex, 1);
});

test('side avatar selects its pet before the centered avatar opens the detail', async () => {
  const special = { id: 'pet b?/名', name: '团子' };
  const reads = [];
  const home = page('home', { ...careApi, listPets: async () => ({ pets: [carePets[0], special] }),
    listCareLogs: async ({ petId }) => { reads.push(petId); return { logs: [] }; } });
  const routes = [];
  wx.navigateTo = ({ url }) => routes.push(url);
  await home.loadSummary();
  const tap = id => home.onPetAvatarTap({ currentTarget: { dataset: { id } } });
  tap(special.id);
  assert.equal(home.data.selectedPetId, 'pet-a');
  assert.equal(home.data.petSliding, true);
  tap(special.id);
  assert.deepEqual(routes, []);
  await home.finishPetSlide();
  assert.equal(home.data.selectedPetId, special.id);
  assert.equal(home.data.petIndex, 1);
  assert.deepEqual(reads, ['pet-a', special.id]);
  await home.onPetSwipe({ detail: { current: 0, source: '' } });
  tap('not-own');
  assert.deepEqual(routes, []);
  tap(special.id);
  assert.deepEqual(routes, ['/pages/pet-detail/index?id=' + encodeURIComponent(special.id)]);
  await home.onShow();
  tap('pet-a');
  assert.equal(home.data.petSliding, true);
  await home.finishPetSlide();
  assert.equal(home.data.petIndex, 0);
});

test('care opened from detail follows the requested pet across reorder and never falls back when it disappears', async () => {
  let pets = [carePets[0], carePets[1]];
  const reads = [], writes = [];
  const care = page('care-log', {
    ...careApi, listPets: async () => ({ pets }),
    listCareLogs: async ({ petId }) => { reads.push(petId); return { logs: [] }; },
    createCareLog: async (payload) => { writes.push(payload); },
  });
  care.onLoad({ petId: 'pet-b' });
  await care.onShow();
  assert.equal(care.data.selectedPetId, 'pet-b');
  pets = [...pets].reverse(); await care.onShow();
  assert.equal(care.data.pets[care.data.petIndex].id, 'pet-b');
  pets = [carePets[0]]; await care.onShow();
  await care.submit();
  assert.match(care.data.error, /档案/);
  assert.deepEqual(reads, ['pet-b', 'pet-b']);
  assert.deepEqual(writes, []);
});

test('pet detail separates archive and record failures, and never reads care for an inaccessible pet', async () => {
  let reads = 0;
  const denied = page('pet-detail', {
    getPet: async () => { throw { statusCode: 404 }; },
    listCareLogs: async () => { reads++; return { logs: [] }; },
  });
  denied.onLoad({ id: 'pet-b' }); await denied.onShow();
  assert.equal(denied.data.pet, null);
  assert.equal(denied.data.petError.title, '宠物档案不可用');
  assert.equal(reads, 0);
  const detail = page('pet-detail', {
    getPet: async (id) => ({ id, name: '米粒', speciesCode: 'rat' }),
    listCareLogs: async () => { throw { statusCode: 503 }; },
  });
  detail.onLoad({ id: 'pet-a' }); await detail.onShow();
  assert.equal(detail.data.pet.id, 'pet-a');
  assert.equal(detail.data.petError, null);
  assert.equal(detail.data.recordsError.title, '服务暂时不可用');
  detail.openEdit(); assert.deepEqual(navigation, ['navigateTo', '/pages/pet-edit/index?id=pet-a']);
  detail.openCare(); assert.deepEqual(navigation, ['navigateTo', '/pages/care-log/index?petId=pet-a']);
});

test('pet detail charts only valid recorded weights and ignores late responses after refreshing', async () => {
  const delayed = deferred();
  let calls = 0;
  const measured = (id, petId, value, day) => ({ id, petId, value, kind: '体重', recordedAt: '2026-11-' + day + 'T09:00:00Z' });
  const detail = page('pet-detail', {
    getPet: async (id) => ({ id, name: '米粒', speciesCode: 'rat' }),
    listCareLogs: async ({ petId, limit }) => {
      assert.equal(petId, 'pet-a'); assert.equal(limit, 100);
      if (++calls === 1) return delayed.promise;
      return { logs: [measured('new', petId, '0.382kg', '23'), measured('old', petId, '376 克', '20'),
        measured('other', 'pet-b', '500g', '23'), measured('invalid', petId, '900', '23'),
        { ...measured('care', petId, '12g', '22'), kind: '喂食' }, { ...measured('foreign', 'pet-b', '1', '23'), kind: '清洁' }] };
    },
  });
  detail.onLoad({ id: 'pet-a' });
  const initial = detail.onShow();
  await Promise.resolve();
  await detail.onShow();
  delayed.resolve({ logs: [measured('late', 'pet-a', '88g', '23')] }); await initial;
  assert.deepEqual(detail.data.weights.map(row => row.grams), [376, 382]);
  assert.equal(detail.data.weightDelta, '+6 g'); assert.equal(detail.data.plot.segments.length, 1);
  assert.deepEqual(detail.data.recentCare.map(row => row.kind), ['喂食']);
  detail.setChartMode({ currentTarget: { dataset: { mode: 'bar' } } });
  assert.equal(detail.data.plot.ticks.at(-1), '0');
  const [olderBar, newerBar] = detail.data.plot.points;
  assert.ok(olderBar.barHeight > 0 && newerBar.barHeight > olderBar.barHeight);
  assert.ok(Math.abs(olderBar.barHeight / newerBar.barHeight - 376 / 382) < 1e-9);
  assert.equal(detail.data.latestWeight.grams, 382);
});

test('native pet form removes size ranking without clearing legacy size data on edit', async () => {
  const writes = [];
  const form = page('pet-edit', {
    getPet: async () => ({ name: '团子', speciesCode: 'rat', sizeLevel: 4, lifeStage: 'adult' }),
    updatePet: async (id, payload) => { writes.push(payload); },
  });
  wx.setNavigationBarTitle = () => {};
  await form.onLoad({ id: 'existing' }); await form.submit();
  assert.equal(Object.hasOwn(form.data.form, 'sizeLevel'), false);
  assert.equal(Object.hasOwn(writes[0], 'sizeLevel'), false);
  const wxml = fs.readFileSync(path.join(root, 'pages/pet-edit/index.wxml'), 'utf8');
  assert.doesNotMatch(wxml, /体型等级|onSizeChange|<slider/);
  app.globalData.mockMode = true;
  assert.equal((await api.createPet({ name: '未评定体型', speciesCode: 'rat' })).sizeLevel, null);
});

test('native pet life stages support subadult and keep unsupported ages explicit by exact species', async () => {
  const saved = [];
  const form = page('pet-edit', { createPet: async payload => { CreatePetRequestSchema.parse(payload); saved.push(payload); } });
  assert.deepEqual(form.data.lifeStageOptions.map(option => option.value), ['juvenile', 'subadult', 'adult', 'senior', 'unknown']);
  assert.equal(form.data.lifeStageOptions[form.data.lifeStageIndex].value, 'unknown');
  form.onInput({ currentTarget: { dataset: { field: 'name' } }, detail: { value: '团子' } });
  form.onSpeciesChange({ detail: { value: '1' } });
  form.onInput({ currentTarget: { dataset: { field: 'breed' } }, detail: { value: '豹纹守宫' } });
  assert.equal(form.data.lifeStageReference.speciesName, '豹纹守宫');
  assert.match(form.data.lifeStageOptions[0].label, /0–7 个月/);
  assert.match(form.data.lifeStageOptions[1].label, /7–12 个月/);
  assert.match(form.data.lifeStageOptions[2].label, /12 个月以上/);
  assert.match(form.data.lifeStageOptions[3].label, /年月待核实/);
  form.onLifeStageChange({ detail: { value: '1' } });
  await form.submit(); assert.equal(saved[0].lifeStage, 'subadult');
});

test('life-stage references never extrapolate ages across broad species categories or guess unknown stored values', async () => {
  const { getLifeStageReference, lifeStageLabel } = require(path.join(root, 'utils/life-stages.js'));
  assert.equal(getLifeStageReference('gecko', '豹纹').speciesName, '具体物种待确认');
  assert.equal(getLifeStageReference('gecko', '玉米蛇').speciesName, '具体物种待确认');
  assert.equal(getLifeStageReference('snake', 'Pantherophis guttatus').speciesName, '玉米蛇');
  assert.equal(getLifeStageReference('parrot', '虎皮鹦鹉').speciesName, '虎皮鹦鹉');
  assert.equal(getLifeStageReference('other', '', '刺猬').speciesName, '刺猬');
  assert.equal(lifeStageLabel('subadult'), '亚成体');
  assert.equal(lifeStageLabel('adult'), '成体');
  wx.setNavigationBarTitle = () => {};
  for (const lifeStage of ['subadult', 'future_stage']) {
    const form = page('pet-edit', { getPet: async () => ({ name: '团子', speciesCode: 'snake', breed: '玉米蛇', lifeStage }) });
    await form.onLoad({ id: 'existing' });
    const expected = lifeStage === 'subadult' ? 'subadult' : 'unknown';
    assert.equal(form.data.form.lifeStage, expected);
    assert.equal(form.data.lifeStageOptions[form.data.lifeStageIndex].value, expected);
    if (lifeStage === 'future_stage') assert.match(form.data.lifeStageWarning, /重新确认/);
  }
});

test('bird senior ages remain species-specific and do not fill unrelated life stages', async () => {
  const { getLifeStageReference, getLifeStageOptions } = require(path.join(root, 'utils/life-stages.js'));
  for (const [name, senior] of [['虎皮鹦鹉', '超过 6 年'], ['Nymphicus hollandicus', '超过 12 年']]) {
    const reference = getLifeStageReference('parrot', name);
    const options = getLifeStageOptions(reference);
    assert.equal(reference.ranges.senior, senior);
    assert.equal(options[3].label, `老年（${senior}）`);
    assert.ok(options.slice(0, 3).every(option => option.label.includes('年月待核实')));
    assert.match(reference.sourceLabel, /AAV/);
    assert.match(reference.note, /不代表疾病诊断/);
  }
  assert.equal(getLifeStageReference('parrot', '鹦鹉').ranges, null);
  assert.equal(getLifeStageReference('gecko', '虎皮鹦鹉').ranges, null);
  assert.equal(getLifeStageReference('other', '', '玄凤鹦鹉').ranges.senior, '超过 12 年');
  const form = page('pet-edit');
  form.onSpeciesChange({ detail: { value: '3' } });
  form.onInput({ currentTarget: { dataset: { field: 'breed' } }, detail: { value: '虎皮鹦鹉' } });
  assert.equal(form.data.form.lifeStage, 'unknown');
  assert.equal(form.data.lifeStageOptions[3].label, '老年（超过 6 年）');
  form.onInput({ currentTarget: { dataset: { field: 'breed' } }, detail: { value: '玄凤鹦鹉' } });
  assert.equal(form.data.lifeStageOptions[3].label, '老年（超过 12 年）');
});

test('AAV geriatric ages match only six exact parrot species and leave earlier stages pending', () => {
  const { getLifeStageReference, getLifeStageOptions } = require(path.join(root, 'utils/life-stages.js'));
  const references = [
    ['Agapornis roseicollis', '桃脸牡丹鹦鹉', '超过 10 年'],
    ['Psittacus erithacus', '非洲灰鹦鹉', '超过 15 年'],
    ['Eolophus roseicapilla', '粉红凤头鹦鹉（Galah）', '超过 18 年'],
    ['Cacatua alba', '白凤头鹦鹉', '超过 20 年'],
    ['Amazona aestiva', '蓝顶亚马逊鹦鹉', '超过 25 年'],
    ['Ara ararauna', '琉璃金刚鹦鹉（蓝黄金刚鹦鹉）', '超过 30 年'],
  ];
  for (const [latinName, speciesName, senior] of references) {
    const reference = getLifeStageReference('parrot', latinName);
    assert.equal(reference.speciesName, speciesName);
    assert.equal(reference.ranges.senior, senior);
    assert.ok(getLifeStageOptions(reference).slice(0, 3).every(option => option.label.includes('年月待核实')));
    assert.match(reference.note, /老年养护参考/);
  }
  for (const broadName of ['鹦鹉', '金刚鹦鹉', '凤头鹦鹉', '牡丹鹦鹉']) {
    assert.equal(getLifeStageReference('parrot', broadName).ranges, null);
  }
});

test('rat senior reference appears on species selection and does not spread to other rodents', async () => {
  const { getLifeStageReference, getLifeStageOptions } = require(path.join(root, 'utils/life-stages.js'));
  const form = page('pet-edit');
  assert.equal(form.data.lifeStageOptions[3].label, '老年（年月待核实）');
  form.onSpeciesChange({ detail: { value: '0' } });
  assert.equal(form.data.lifeStageOptions[3].label, '老年（超过 1 年 6 个月）');
  assert.equal(form.data.form.lifeStage, 'unknown');
  assert.ok(form.data.lifeStageOptions.slice(0, 3).every(option => option.label.includes('年月待核实')));
  const reference = getLifeStageReference('rat', '卷毛');
  assert.equal(reference.ranges.senior, '超过 1 年 6 个月');
  assert.match(reference.sourceLabel, /Molesey Vets/);
  assert.equal(getLifeStageReference('other', '', 'Rattus norvegicus').ranges.senior, reference.ranges.senior);
  for (const species of ['仓鼠', '沙鼠', 'rat', '鼠类']) {
    assert.equal(getLifeStageReference('other', '', species).ranges, null);
  }
  form.onSpeciesChange({ detail: { value: '2' } });
  assert.ok(form.data.lifeStageOptions.slice(0, 4).every(option => option.label.includes('年月待核实')));
  form.onSpeciesChange({ detail: { value: '0' } });
  assert.equal(form.data.lifeStageOptions[3].label, '老年（超过 1 年 6 个月）');
  assert.equal(form.data.form.lifeStage, 'unknown');
  assert.equal(getLifeStageOptions(getLifeStageReference('parrot', '虎皮鹦鹉'))[3].label, '老年（超过 6 年）');
});

test('editing an unrecognized legacy stage requires explicit confirmation before any update', async () => {
  const updates = [];
  wx.setNavigationBarTitle = () => {};
  const form = page('pet-edit', {
    getPet: async () => ({ name: '旧档案', speciesCode: 'rat', lifeStage: 'future_stage' }),
    updatePet: async (id, payload) => { updates.push(payload); },
  });
  await form.onLoad({ id: 'existing' });
  form.onInput({ currentTarget: { dataset: { field: 'name' } }, detail: { value: '只改名字' } });
  await form.submit(); assert.equal(updates.length, 0);
  form.onLifeStageChange({ detail: { value: String(form.data.lifeStageOptions.findIndex(option => option.value === 'unknown')) } });
  await form.submit(); assert.equal(updates.length, 1); assert.equal(updates[0].lifeStage, 'unknown');
});

test('home weight editor opens as a modal and fixes the pet until canceled or saved', async () => {
  const home = page('home', careApi);
  await home.loadSummary(); home.setData({ weightNotice: '体重已保存' }); home.openWeightModal();
  assert.equal(home.data.weightNotice, '');
  assert.equal(home.data.activeModal, 'weight'); assert.equal(home.data.modalPetId, 'pet-a');
  await home.onPetSwipe({ detail: { current: 1 } });
  assert.equal(home.data.selectedPetId, 'pet-a');
  home.onWeightInput({ detail: { value: '321' } }); home.closeModal();
  assert.equal(home.data.activeModal, ''); assert.equal(home.data.weightInput, '321');
  await home.selectPet({ currentTarget: { dataset: { id: 'pet-b' } } });
  home.openWeightModal(); assert.equal(home.data.modalPetId, 'pet-b');
  assert.equal(home.data.weightInput, '');
});

test('home line and bar views use the same valid weights and single measurements never gain fake segments', async () => {
  let logs = [{ id: 'one', petId: 'pet-a', kind: '体重', value: '320g', recordedAt: '2026-11-15T00:00:00Z' }];
  const home = page('home', { ...careApi, listCareLogs: async () => ({ logs }) });
  await home.loadSummary(); assert.equal(home.data.weightChart.points.length, 1); assert.equal(home.data.weightChart.segments.length, 0);
  logs.push({ id: 'two', petId: 'pet-a', kind: '体重', value: '0.325kg', recordedAt: '2026-11-16T00:00:00Z' });
  await home.loadWeights();
  const history = structuredClone(home.data.weightChart.history);
  home.setChartMode({ currentTarget: { dataset: { mode: 'line' } } });
  assert.equal(home.data.weightChartMode, 'line'); assert.equal(home.data.weightChart.segments.length, 1);
  assert.equal(home.data.weightChart.points.at(-1).grams, 325);
  assert.ok(home.data.weightChart.segments.every(line => Number.isFinite(line.angle) && line.length > 0));
  home.setChartMode({ currentTarget: { dataset: { mode: 'bar' } } });
  assert.deepEqual(home.data.weightChart.history, history);
});

test('home and detail line charts preserve elapsed time and handle coincident measurements', async () => {
  const recordedAt = ['2025-12-31T12:00:00Z', '2026-01-01T12:00:00Z', '2026-01-10T12:00:00Z'];
  const series = (kind) => recordedAt.map((time, index) => ({
    id: kind + index, petId: 'pet-a', kind, value: (index + 30) + 'g', recordedAt: time,
  }));
  let logs = [...series('体重'), ...series('喂食')];
  const listCareLogs = async () => ({ logs });
  const home = page('home', { ...careApi, listCareLogs });
  const detail = page('pet-detail', {
    getPet: async () => carePets[0], listCareLogs,
    listPetGrowthEntries: async () => ({ entries: [], hasMore: false }),
  });
  detail.onLoad({ id: 'pet-a' });
  await Promise.all([home.loadSummary(), detail.onShow()]);
  for (const chart of [home.data.weightChart, home.data.feedingChart, detail.data.plot]) {
    const [first, second, last] = chart.points;
    assert.ok(Math.abs((second.x - first.x) / (last.x - first.x) - 0.1) < 0.0001);
  }
  assert.deepEqual(home.data.feedingChart.dates, { first: '2025-12-31', middle: '', last: '2026-01-10' });
  assert.deepEqual(detail.data.dates, home.data.feedingChart.dates);
  detail.setChartMode({ currentTarget: { dataset: { mode: 'bar' } } });
  const [firstBar, secondBar, lastBar] = detail.data.plot.points;
  assert.equal(secondBar.x - firstBar.x, lastBar.x - secondBar.x);

  logs = logs.map(record => ({ ...record, recordedAt: recordedAt[1] }));
  await home.loadWeights();
  assert.equal(home.data.feedingChart.segments.length, 0);
  assert.ok(home.data.feedingChart.points.every(point => point.x === 122));
  assert.deepEqual(home.data.feedingChart.dates, { first: '', middle: '01-01', last: '' });
});

test('home feeding card reads only the selected pets latest feeding without inventing quantities', async () => {
  const home = page('home', { ...careApi, listCareLogs: async () => ({ logs: [
    { id: 'old', petId: 'pet-a', kind: '喂食', value: '2只蟋蟀', recordedAt: '2026-11-14T00:00:00Z' },
    { id: 'latest', petId: 'pet-a', kind: '喂食', value: null, note: '正常进食', recordedAt: '2026-11-16T00:00:00Z' },
    { id: 'unitless', petId: 'pet-a', kind: '喂食', value: '88', recordedAt: '2026-11-14T00:00:00Z' },
    { id: 'combined', petId: 'pet-a', kind: '喂食', value: '主粮 5 g + 蟋蟀 2 只', recordedAt: '2026-11-15T00:00:00Z' },
    { id: 'foreign', petId: 'pet-b', kind: '喂食', value: '999g', recordedAt: '2026-11-17T00:00:00Z' },
    { id: 'water', petId: 'pet-a', kind: '换水', value: '100ml', recordedAt: '2026-11-18T00:00:00Z' },
  ] }) });
  await home.loadSummary();
  assert.equal(home.data.latestFeeding.id, 'latest');
  assert.equal(home.data.latestFeeding.displayValue, '已记录喂食');
  assert.equal(home.data.latestFeeding.note, '正常进食');
  assert.deepEqual(home.data.feedingChart.history, []);
  assert.equal(home.data.feedingChart.latest, null);
});

test('home feeding grams use the existing care payload and chart without mixing with body weight or other pets', async () => {
  const logs = [
    { id: 'old', petId: 'pet-a', kind: '喂食', value: '5.025 克', recordedAt: '2026-11-14T00:00:00Z' },
    { id: 'weight', petId: 'pet-a', kind: '体重', value: '300g', recordedAt: '2026-11-15T00:00:00Z' },
    { id: 'other', petId: 'pet-b', kind: '喂食', value: '99g', recordedAt: '2026-11-15T00:00:00Z' },
  ];
  const writes = [];
  const home = page('home', { ...careApi, listCareLogs: async () => ({ logs }),
    createCareLog: async (payload) => { writes.push(payload); logs.push({ id: 'new', ...payload }); } });
  await home.loadSummary();
  assert.equal(home.data.feedingChart.points.length, 1);
  assert.equal(home.data.feedingChart.latest.grams, 5.025);
  assert.equal(home.data.feedingChart.latest.displayValue, '5');
  assert.deepEqual(home.data.feedingChart.segments, []);
  home.openCareModal({ currentTarget: { dataset: { kind: '喂食' } } });
  home.onFeedingGrams({ detail: { value: '0.12' } });
  await home.saveCareRecord();
  assert.equal(writes.length, 0);
  assert.equal(home.data.activeModal, 'care');
  home.onFeedingGrams({ detail: { value: '5.6' } });
  home.onCareValue({ detail: { value: '主粮' } });
  home.onCareNote({ detail: { value: '正常进食' } });
  await home.saveCareRecord();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].petId, 'pet-a');
  assert.equal(writes[0].kind, '喂食');
  assert.equal(writes[0].value, '5.6g');
  assert.equal(writes[0].note, '食物：主粮\n正常进食');
  assert.deepEqual(home.data.feedingChart.history.map(item => item.grams), [5.025, 5.6]);
  assert.equal(home.data.feedingChart.change, '+0.6 g');
  assert.equal(home.data.feedingChart.segments.length, 1);
  home.setChartMode({ currentTarget: { dataset: { kind: '喂食', mode: 'line' } } });
  assert.equal(home.data.feedingChartMode, 'line');
  assert.equal(home.data.weightChartMode, 'bar');
  assert.equal(home.data.weightChart.latest.grams, 300);
  await home.selectPet({ currentTarget: { dataset: { id: 'pet-b' } } });
  assert.deepEqual(home.data.feedingChart.history.map(item => item.grams), [99]);
});

test('home four care buttons open confirmation modals and save once to their fixed pet', async () => {
  for (const kind of ['喂食', '换水', '清洁', '生病']) {
    const pending = deferred(); const writes = [];
    const home = page('home', { ...careApi, createCareLog: async payload => { writes.push(payload); await pending.promise; } });
    await home.loadSummary(); home.openCareModal({ currentTarget: { dataset: { kind } } });
    assert.equal(home.data.activeModal, 'care'); assert.equal(writes.length, 0);
    home.onCareNote({ detail: { value: '今天的观察' } }); home.onCareValue({ detail: { value: kind === '喂食' ? '2只蟋蟀' : '' } });
    const save = home.saveCareRecord();
    home.closeModal(); await home.onPetSwipe({ detail: { current: 1 } }); await home.saveWeight(); await home.saveCareRecord();
    assert.equal(home.data.activeModal, 'care'); assert.equal(home.data.selectedPetId, 'pet-a');
    pending.resolve(); await save;
    assert.equal(writes.length, 1); assert.equal(writes[0].petId, 'pet-a'); assert.equal(writes[0].kind, kind);
    assert.equal(home.data.activeModal, ''); assert.equal(home.data.careSaving, false);
  }
});

test('ambiguous home care failures preserve their own drafts and require a successful read before retry', async () => {
  let writes = 0; let readFails = false;
  const home = page('home', { ...careApi, listCareLogs: async () => { if (readFails) throw { statusCode: 503 }; return { logs: [] }; },
    createCareLog: async () => { writes++; throw { statusCode: 502 }; } });
  await home.loadSummary(); home.openCareModal({ currentTarget: { dataset: { kind: '喂食' } } });
  home.onCareNote({ detail: { value: '喂食草稿' } }); await home.saveCareRecord(); await home.saveCareRecord();
  assert.equal(writes, 1); assert.equal(home.data.saveCheck, 'pending');
  home.closeModal(); home.openCareModal({ currentTarget: { dataset: { kind: '清洁' } } });
  assert.equal(home.data.careNote, ''); home.closeModal(); home.openCareModal({ currentTarget: { dataset: { kind: '喂食' } } });
  assert.equal(home.data.careNote, '喂食草稿'); assert.equal(home.data.saveCheck, 'pending');
  readFails = true; await home.checkHomeSave(); assert.equal(home.data.saveCheck, 'failed');
  readFails = false; await home.checkHomeSave(); assert.equal(home.data.saveCheck, 'missing');
  await home.saveCareRecord(); assert.equal(writes, 1);
});

test('home keeps the current draft and pet fixed until reconciliation finishes', async () => {
  const pending = deferred();
  let reads = 0; let writes = 0;
  const home = page('home', { ...careApi,
    listCareLogs: async () => ++reads === 1 ? { logs: [] } : pending.promise,
    createCareLog: async () => { writes++; throw { statusCode: 502 }; },
  });
  const open = (kind) => home.openCareModal({ currentTarget: { dataset: { kind } } });
  await home.loadSummary();
  for (const kind of ['喂食', '清洁']) {
    open(kind); home.onCareNote({ detail: { value: kind + '草稿' } });
    await home.saveCareRecord(); home.closeModal();
  }
  open('喂食');
  const refresh = home.checkHomeSave();
  home.closeModal(); open('清洁');
  await home.selectPet({ currentTarget: { dataset: { id: 'pet-b' } } });
  assert.equal(home.data.careKind, '喂食');
  assert.equal(home.data.selectedPetId, 'pet-a');
  pending.resolve({ logs: [] }); await refresh;
  assert.equal(home.data.saveCheck, 'missing');
  assert.equal(home.data.careNote, '喂食草稿');
  await home.saveCareRecord(); assert.equal(writes, 2);
});

test('illness observations require a description and the device page only reads the selected pet', async () => {
  let writes = 0;
  const home = page('home', { ...careApi, createCareLog: async () => { writes++; } });
  await home.loadSummary(); home.openCareModal({ currentTarget: { dataset: { kind: '生病' } } });
  await home.saveCareRecord(); assert.equal(writes, 0);
  home.closeModal();
  await home.selectPet({ currentTarget: { dataset: { id: 'pet-b' } } });
  home.openDevice();
  assert.deepEqual(navigation, ['navigateTo', '/pages/pet-devices/index?petId=pet-b']);

  const ids = [];
  const createPage = () => page('pet-devices', { getPet: async (id) => {
    ids.push(id);
    return { id: 'pet-b', name: '团子' };
  } });
  const devices = createPage();
  await devices.onLoad({ petId: 'pet-b' });
  assert.equal(devices.data.petName, '团子');
  assert.equal(devices.data.error, '');
  const invalid = createPage();
  await invalid.onLoad({ petId: 'pet-a' });
  assert.match(invalid.data.error, /不可用/);
  assert.equal(invalid.data.petName, '');
  await createPage().onLoad({});
  assert.deepEqual(ids, ['pet-b', 'pet-a']);
});

test('home care drafts stay with their pet after switching away and returning', async () => {
  const home = page('home', careApi);
  await home.loadSummary(); home.openCareModal({ currentTarget: { dataset: { kind: '喂食' } } });
  home.onCareValue({ detail: { value: '主粮' } }); home.onFeedingGrams({ detail: { value: '5.5' } }); home.onCareNote({ detail: { value: 'A 的草稿' } }); home.closeModal();
  await home.selectPet({ currentTarget: { dataset: { id: 'pet-b' } } });
  home.openCareModal({ currentTarget: { dataset: { kind: '喂食' } } });
  assert.equal(home.data.careValue, ''); assert.equal(home.data.careNote, ''); assert.equal(home.data.feedingGrams, '');
  home.onCareNote({ detail: { value: 'B 的草稿' } }); home.closeModal();
  await home.selectPet({ currentTarget: { dataset: { id: 'pet-a' } } });
  home.openCareModal({ currentTarget: { dataset: { kind: '喂食' } } });
  assert.equal(home.data.careValue, '主粮'); assert.equal(home.data.careNote, 'A 的草稿'); assert.equal(home.data.feedingGrams, '5.5');
});

test('confirmed home care writes remain saved when their following read fails', async () => {
  let reads = 0; let writes = 0;
  const home = page('home', { ...careApi,
    listCareLogs: async () => { if (++reads > 1) throw { statusCode: 503 }; return { logs: [] }; },
    createCareLog: async () => { writes++; },
  });
  await home.loadSummary(); home.openCareModal({ currentTarget: { dataset: { kind: '换水' } } });
  await home.saveCareRecord(); await home.saveCareRecord();
  assert.equal(writes, 1); assert.equal(home.data.activeModal, '');
  assert.match(home.data.recordNotice, /换水已保存/); assert.match(home.data.recordNotice, /暂未刷新/);
  assert.equal(home.data.saveCheck, ''); assert.equal(home.data.careNote, '');
});
