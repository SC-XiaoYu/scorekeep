/* S5 偏好开关静态/行为校验（不渲染、不联网）
 * F1 待办震动提醒（默认开）：默认值 / 读写回环 / 清缓存保留 / 5 类待办首次弹出处接线 / 静默失败。
 * F2 记录「来源去向」默认展开（默认关）：默认值 / 数据流 decorate → record-list → record-item / 默认关等价旧行为。
 * 另守 S4 契约：settings.wxss 不得回写数字 rpx 字号。
 */
'use strict';

const { test, beforeEach } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { installEnv, load, MP } = require('../helpers/ui-env');

installEnv();

const SET_WXML = path.join(MP, 'pages/settings/settings.wxml');
const SET_WXSS = path.join(MP, 'pages/settings/settings.wxss');
const ROOM_JS = path.join(MP, 'pages/room/room.js');
const STORE_JS = path.join(MP, 'services/room-store.js');
const LIST_WXML = path.join(MP, 'components/record-list/record-list.wxml');

const prefs = require('../../miniprogram/utils/settings');
const storage = require('../../miniprogram/utils/storage');
const haptics = require('../../miniprogram/utils/haptics');

function read(file) {
  return fs.readFileSync(file, 'utf8');
}

function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, '');
}

/* 每个用例独立的内存存储：避免用例间互相污染（排序无关） */
let mem;
beforeEach(() => {
  mem = new Map();
  global.wx.getStorageSync = (k) => (mem.has(k) ? mem.get(k) : '');
  global.wx.setStorageSync = (k, v) => mem.set(k, v);
  global.wx.removeStorageSync = (k) => mem.delete(k);
  global.wx.getStorageInfoSync = () => ({ keys: Array.from(mem.keys()) });
});

test('F1/F2 默认值：无存储时 hapticPending()=true、expandRecordDetails()=false', () => {
  assert.strictEqual(prefs.hapticPending(), true, '待办震动提醒默认应为开');
  assert.strictEqual(prefs.expandRecordDetails(), false, '来源去向默认展开默认应为关（等价旧行为）');
  assert.strictEqual(mem.size, 0, '读取默认值不应写入存储');
});

test('F1/F2 写入后可读回，且「清除缓存」保留两个新偏好', () => {
  prefs.setHapticPending(false);
  prefs.setExpandRecordDetails(true);
  assert.strictEqual(prefs.hapticPending(), false);
  assert.strictEqual(prefs.expandRecordDetails(), true);

  // 业务缓存键 + 两个新偏好键一起走 clearBusiness，只应清掉业务键
  storage.set('room_cache_probe', 'x');
  storage.clearBusiness();
  assert.strictEqual(storage.get('room_cache_probe', 'gone'), 'gone', '业务缓存应被清除');
  assert.strictEqual(prefs.hapticPending(), false, '清除缓存不应丢失「待办震动提醒」');
  assert.strictEqual(prefs.expandRecordDetails(), true, '清除缓存不应丢失「来源去向默认展开」');
});

test('KEEP_ON_CLEAR 含两个新键，且既有 4 个偏好键未被改名或删除', () => {
  assert.ok(storage.KEEP_ON_CLEAR.includes('haptic_pending'));
  assert.ok(storage.KEEP_ON_CLEAR.includes('record_expand_all'));
  for (const key of ['theme_mode', 'confirm_submit', 'hide_invalid', 'show_invalid_types']) {
    assert.ok(storage.KEEP_ON_CLEAR.includes(key), `既有偏好键 ${key} 不应被移出 KEEP_ON_CLEAR`);
  }
  assert.strictEqual(prefs.HAPTIC_PENDING, 'haptic_pending');
  assert.strictEqual(prefs.RECORD_EXPAND_ALL, 'record_expand_all');
  assert.strictEqual(prefs.HIDE_INVALID, 'hide_invalid');
  assert.strictEqual(prefs.SHOW_TYPES, 'show_invalid_types');
});

test('settings.wxml 接入两个开关，settings.js 定义对应 handler 且沿用 toggleConfirm 写法', () => {
  const wxml = read(SET_WXML);
  assert.ok(/bindchange="toggleHapticPending"/.test(wxml), '缺少「待办震动提醒」开关绑定');
  assert.ok(/bindchange="toggleExpandDetails"/.test(wxml), '缺少「默认展开来源去向」开关绑定');
  assert.ok(/checked="\{\{hapticPending\}\}"/.test(wxml), '开关未读取 hapticPending');
  assert.ok(/checked="\{\{expandDetails\}\}"/.test(wxml), '开关未读取 expandDetails');
  assert.ok(wxml.indexOf('待办震动提醒') > wxml.indexOf('隐藏未生效记录'), '新开关应排在「记账」分组既有开关之后');
  assert.ok(wxml.indexOf('默认展开来源去向') > wxml.indexOf('待办震动提醒'));

  const cfg = load('pages/settings/settings.js');
  for (const name of ['toggleHapticPending', 'toggleExpandDetails']) {
    assert.strictEqual(typeof cfg[name], 'function', `settings.${name} 缺失`);
  }
  // 与 toggleConfirm 同款：读 e.detail.value → 落偏好 → setData → toast 反馈
  for (const name of ['toggleHapticPending', 'toggleExpandDetails']) {
    const body = cfg[name].toString();
    assert.ok(/e\.detail\.value/.test(body), `${name} 应读取开关值`);
    assert.ok(/setData\(/.test(body), `${name} 应回写本地状态`);
    assert.ok(/toast\.show\(/.test(body), `${name} 应给出 toast 反馈`);
  }
  assert.strictEqual(typeof cfg.data.hapticPending, 'boolean');
  assert.strictEqual(typeof cfg.data.expandDetails, 'boolean');
});

test('S4 契约：settings.wxss 仍无数字 rpx 字号字面量', () => {
  const src = stripComments(read(SET_WXSS));
  const literal = src.match(/font-size\s*:\s*\d+rpx/g) || [];
  assert.deepStrictEqual(literal, [], `settings.wxss 回退了硬编码字号：${literal.join(', ')}`);
});

test('haptics.tap 只调 wx.vibrateShort({type:"light"})，且 API 异常 / 无 wx 环境均静默', () => {
  const saved = global.wx;
  const calls = [];
  global.wx = Object.assign({}, saved, {
    vibrateShort: (opts) => calls.push(opts)
  });
  try {
    assert.doesNotThrow(() => haptics.tap());
    assert.strictEqual(calls.length, 1, '应恰好震动一次');
    assert.strictEqual(calls[0].type, 'light');
    assert.strictEqual(typeof calls[0].fail, 'function', '必须带 fail 回调，静默失败');

    global.wx = { vibrateShort: () => { throw new Error('device unsupported'); } };
    assert.doesNotThrow(() => haptics.tap(), 'vibrateShort 抛错不得中断业务');

    global.wx = undefined;
    assert.doesNotThrow(() => haptics.tap(), '非微信环境（无 wx）不得抛错');
  } finally {
    global.wx = saved;
  }
});

test('F2 数据流：decorate 写 expandDefault → record-list 传参 → record-item 初始化 expanded', () => {
  const store = read(STORE_JS);
  assert.ok(/const expandDefault = prefs\.expandRecordDetails\(\);/.test(store), 'decorate 未读取默认展开偏好');
  assert.ok(/expandDefault\s*\n?\s*\}\);/.test(store) || /expandDefault,/.test(store), '记录视图未携带 expandDefault');

  const list = read(LIST_WXML);
  assert.ok(/expandDefault="\{\{rec\.expandDefault\}\}"/.test(list), '批次内记录未传入 expandDefault');
  assert.ok(/expandDefault="\{\{item\.record\.expandDefault\}\}"/.test(list), '单笔记录未传入 expandDefault');

  const item = load('components/record-item/record-item.js');
  const prop = item.properties && item.properties.expandDefault;
  assert.ok(prop, 'record-item 缺少 expandDefault property');
  assert.strictEqual(prop.type, Boolean);
  assert.strictEqual(prop.value, false, '默认必须 false（等价旧行为）');

  // 挂载时的初始化语义（用最小 setData 桩模拟组件实例）
  function mount(expandDefault) {
    const inst = {
      data: { expandDefault, expanded: false },
      setData(patch) {
        this.data = Object.assign({}, this.data, patch);
      }
    };
    item.lifetimes.attached.call(inst);
    return inst.data.expanded;
  }
  assert.strictEqual(mount(false), false, '默认关时不得自动展开');
  assert.strictEqual(mount(true), true, '默认开时应自动展开');
  assert.strictEqual(item.methods.onTap.toString().indexOf('expanded: !this.data.expanded') >= 0, true, '点击折叠语义被改动');
});

test('F1 接线：5 类待办模态首次弹出处各调用一次，且前置判断开关', () => {
  const src = read(ROOM_JS);
  assert.ok(/const prefs = require\('\.\.\/\.\.\/utils\/settings'\)/.test(src), 'room.js 未接入偏好');
  assert.ok(/const haptics = require\('\.\.\/\.\.\/utils\/haptics'\)/.test(src), 'room.js 未接入震动工具');
  assert.ok(
    /tapPendingHaptic\(\)\s*\{[^}]*prefs\.hapticPending\(\)[^}]*haptics\.tap\(\)/s.test(src),
    'tapPendingHaptic 未前置判断 hapticPending 开关'
  );
  const calls = (src.match(/this\.tapPendingHaptic\(\);/g) || []).length;
  assert.strictEqual(calls, 5, `5 类待办模态应各震动一次，实际 ${calls} 处`);
});
