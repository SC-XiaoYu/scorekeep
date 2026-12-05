/* T48/T56 客户端回归：退房后重进自愈 + 切回节流自愈 + 超时手动重试窗 + per-room 状态卫生 + 到期文案口径
 * 覆盖用户裁决：
 *   1. 已退出房间再次进入 → 房间页自动 room.join 恢复记账权限（单次、不循环）；
 *   2. 「只看自己」不跨房间/不跨重进保留；
 *   3. 到期文案与「24 小时到期 + 1 小时宽限后强制解散」一致；
 *   4. T56「切回时也自愈，但不过度尝试，超时给手动重试」：onShow 也尝试（最多 2 次、间隔 ≥10s）、
 *      3s 未成功弹手动重试窗、稍后不再自动尝试、成功后零副作用。
 * 不渲染、不联网：wx.cloud 存根 + 模块桩，断言调用序列与次数。
 */
'use strict';

const { test, beforeEach } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { installEnv, load, MP } = require('../helpers/ui-env');

installEnv();

const store = require('../../miniprogram/services/room-store');
const api = require('../../miniprogram/services/api');
const presence = require('../../miniprogram/services/presence');
const toast = require('../../miniprogram/utils/toast');

// ── 云函数存根：按 action 路由；支持挂起（deferred）与业务错误码
let cloudCalls = [];
function installCloud(routes) {
  cloudCalls = [];
  global.wx.cloud.callFunction = (opts) => {
    const { action } = opts.data;
    const payload = opts.data.payload || {};
    cloudCalls.push({ action, payload });
    const h = (routes || {})[action];
    const out = typeof h === 'function' ? h(payload) : h;
    return Promise.resolve(out).then((res) => {
      if (res && res.__error) return { result: { ok: false, code: res.__error, msg: res.__error } };
      return { result: { ok: true, data: res || {} } };
    });
  };
  // watch 降级：任何 watch 句柄都直接 close，避免测试留下定时器/监听
  global.wx.cloud.database = () => ({
    command: { gt: () => ({}), inc: () => ({}) },
    collection: () => ({
      doc: () => ({ watch: () => ({ close() {} }) }),
      where: () => ({ watch: () => ({ close() {} }) })
    })
  });
}

function deferred() {
  let release;
  const promise = new Promise((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 统一的「本人已离场 + 房间进行中」快照（自愈触发条件） */
function leftState() {
  return {
    room: { _id: 'r1', code: '123456', status: 'playing' },
    me: { openid: 'B', state: 'left' }
  };
}

function member(openid, state, netScore) {
  return { openid, nickName: `玩家${openid}`, state, netScore, isOwner: openid === 'A' };
}

function record(_id) {
  return {
    _id,
    type: 'pay',
    status: 'effective',
    fromOpenid: 'A',
    toOpenid: 'B',
    creatorOpenid: 'A',
    amount: 10,
    seq: 1,
    createdAt: 1796356800000
  };
}

function snapshot(roomId, code, meOpenid, meState, extra) {
  return Object.assign(
    {
      room: { _id: roomId, code, status: 'playing' },
      me: { openid: meOpenid, state: meState, netScore: 0, isOwner: false },
      members: [member('A', 'active', 0), member(meOpenid, meState, 0)],
      records: [],
      batches: [],
      activeBatch: null,
      latestUnit: null,
      permissions: { canRecord: meState === 'active', canExit: meState === 'active' },
      onlineCount: 2,
      recordCount: 0,
      recordsHasMore: false,
      pendingCharge: null
    },
    extra || {}
  );
}

function pageInstance() {
  const page = load('pages/room/room.js');
  const inst = Object.assign({}, page, {
    data: Object.assign({}, page.data, { roomId: 'r1' }),
    setData(patch) {
      Object.assign(this.data, patch);
    }
  });
  // 与真实 onLoad 一致：先复位页面级瞬时态（_rejoinCount / _rejoinAt / _rejoinGaveUp 等）
  inst.resetTransientState();
  return inst;
}

beforeEach(() => {
  store.destroy();
  installCloud({});
});

// ── 1. init 清空 per-room 快照 + onlyMine 复位
test('store.init 清空上一房间快照：旧 me/members/records/permissions 不可见，onlyMine 复位', async () => {
  installCloud({
    'room.get': snapshot('r1', '111111', 'B', 'active', {
      records: [record('rec1')],
      recordCount: 1
    }),
    'record.list': { list: [record('rec1')], nextBeforeSeq: null }
  });
  await store.init('r1');
  await store.setOnlyMine(true);
  const before = store.get();
  assert.strictEqual(before.room._id, 'r1');
  assert.strictEqual(before.me.openid, 'B');
  assert.strictEqual(before.onlyMine, true);
  assert.ok(before.records.some((r) => r._id === 'rec1'));

  // 新房间：room.get 挂起，检查 init 的 loading 阶段不得残留上一房间任何快照
  const gate = deferred();
  installCloud({ 'room.get': () => gate.promise });
  const loading = store.init('r2');
  const st = store.get();
  assert.strictEqual(st.phase, 'loading');
  assert.strictEqual(st.room, null);
  assert.strictEqual(st.me, null);
  assert.deepStrictEqual(st.members, []);
  assert.deepStrictEqual(st.records, []);
  assert.deepStrictEqual(st.batches, []);
  assert.deepStrictEqual(st.permissions, {});
  assert.deepStrictEqual(st.groups, []);
  assert.deepStrictEqual(st.statusTags, []);
  assert.strictEqual(st.activeBatch, null);
  assert.strictEqual(st.latestUnit, null);
  assert.strictEqual(st.pendingCharge, null);
  assert.strictEqual(st.onlyMine, false, '只看自己不得跨房间保留');

  gate.release(snapshot('r2', '222222', 'C', 'active'));
  await loading;
  const after = store.get();
  assert.strictEqual(after.room._id, 'r2');
  assert.strictEqual(after.me.openid, 'C');
  assert.deepStrictEqual(after.records, []);
  store.destroy();
});

// ── 2. _shown（弹窗去重）与 openMap（批次展开）在重进时复位
test('重进时页面级去重态复位：_shown / _prevBatch 清空，openMap 按 roomId 复位', async () => {
  const page = load('pages/room/room.js');
  const inst = Object.assign({}, page, {
    data: Object.assign({}, page.data, { roomId: 'r2' }),
    setData(patch) {
      Object.assign(this.data, patch);
    }
  });
  inst._shown = { payer: 'rec_old', renew: 111 };
  inst._unbalancedShown = { b_old: true };
  inst._prevBatch = { id: 'b_old', status: 'collecting' };
  inst._resultAt = 123;
  inst._rejoinTried = true;

  // reload（显式重新加载）必须复位上述去重态
  const origInit = store.init;
  const origGet = store.get;
  const origStart = presence.start;
  store.init = async () => {};
  store.get = () => ({ room: null, me: null });
  presence.start = () => {};
  try {
    inst.reload();
    await new Promise((r) => setImmediate(r));
  } finally {
    store.init = origInit;
    store.get = origGet;
    presence.start = origStart;
  }
  assert.deepStrictEqual(inst._shown, {});
  assert.deepStrictEqual(inst._unbalancedShown, {});
  assert.strictEqual(inst._prevBatch, null);
  assert.strictEqual(inst._resultAt, null);
  assert.strictEqual(inst._rejoinTried, false);

  // openMap：record-list 以 roomId 变更作为复位信号（换房/重进不残留上一房间展开态）
  const list = load('components/record-list/record-list.js');
  const listInst = {
    data: { openMap: { b_old: true } },
    setData(patch) {
      Object.assign(this.data, patch);
    }
  };
  assert.strictEqual(typeof list.properties.roomId.observer, 'function');
  list.properties.roomId.observer.call(listInst, 'r2');
  assert.deepStrictEqual(listInst.data.openMap, {});

  // 房间页必须把 roomId 传给 record-list，否则 observer 不会触发
  const roomWxml = fs.readFileSync(path.join(MP, 'pages/room/room.wxml'), 'utf8');
  assert.match(roomWxml, /<record-list[\s\S]*?roomId="\{\{roomId\}\}"/);
});

// ── 3. 房间页自愈：left + playing → 调一次 room.join 后 refresh
test('自愈：me.state=left 且 room.status=playing → 调一次 room.join 并 refresh；重复调用不再 join', async () => {
  const inst = pageInstance();
  const calls = [];
  const origGet = store.get;
  const origRefresh = store.refresh;
  const origCall = api.call;
  store.get = () => ({
    room: { _id: 'r1', code: '123456', status: 'playing' },
    me: { openid: 'B', state: 'left' }
  });
  store.refresh = async () => {
    calls.push('refresh');
  };
  api.call = async (action, payload) => {
    calls.push(`${action}:${payload && payload.code}`);
    return { isMember: true, status: 'playing' };
  };
  try {
    await inst.maybeRejoin();
    assert.deepStrictEqual(calls, ['room.join:123456', 'refresh']);
    assert.strictEqual(inst._rejoinTried, true);
    // 防循环：同一页面实例最多尝试一次
    await inst.maybeRejoin();
    assert.deepStrictEqual(calls, ['room.join:123456', 'refresh']);
  } finally {
    store.get = origGet;
    store.refresh = origRefresh;
    api.call = origCall;
  }
});

test('自愈：me.state=active / 非 playing → 零副作用（不调 room.join）', async () => {
  const inst = pageInstance();
  const calls = [];
  const origGet = store.get;
  const origCall = api.call;
  api.call = async (action) => {
    calls.push(action);
    return {};
  };
  try {
    for (const state of [
      { room: { _id: 'r1', code: '123456', status: 'playing' }, me: { openid: 'B', state: 'active' } },
      { room: { _id: 'r1', code: '123456', status: 'settling' }, me: { openid: 'B', state: 'left' } },
      { room: { _id: 'r1', code: '123456', status: 'dissolving' }, me: { openid: 'B', state: 'left' } },
      { room: null, me: null }
    ]) {
      store.get = () => state;
      await inst.maybeRejoin();
    }
    assert.deepStrictEqual(calls, []);
    assert.ok(!inst._rejoinTried, '未尝试时不得标记已尝试');
  } finally {
    store.get = origGet;
    api.call = origCall;
  }
});

// ── 4. join 被拒：按错误码分支提示（不静默失败），且失败后不再重试
test('自愈 join 被拒：ERR_ROOM_LOCKED 提示只读，不 refresh，不重复尝试', async () => {
  const inst = pageInstance();
  const calls = [];
  const toasts = [];
  const origGet = store.get;
  const origRefresh = store.refresh;
  const origCall = api.call;
  const origShow = toast.show;
  store.get = () => ({
    room: { _id: 'r1', code: '123456', status: 'playing' },
    me: { openid: 'B', state: 'left' }
  });
  store.refresh = async () => {
    calls.push('refresh');
  };
  api.call = async (action) => {
    calls.push(action);
    throw Object.assign(new Error('locked'), { code: 'ERR_ROOM_LOCKED' });
  };
  toast.show = (text) => toasts.push(text);
  try {
    await inst.maybeRejoin();
    assert.deepStrictEqual(calls, ['room.join']);
    assert.strictEqual(toasts.length, 1);
    assert.match(toasts[0], /只读/);
    await inst.maybeRejoin();
    assert.deepStrictEqual(calls, ['room.join'], '同一实例失败后不得再次 join');
  } finally {
    store.get = origGet;
    store.refresh = origRefresh;
    api.call = origCall;
    toast.show = origShow;
  }
});

test('自愈 join 被拒：ERR_ROOM_NOT_FOUND 提示房间已解散并返回首页', async () => {
  const inst = pageInstance();
  const toasts = [];
  const homeCalls = [];
  const origGet = store.get;
  const origCall = api.call;
  const origShow = toast.show;
  store.get = () => ({
    room: { _id: 'r1', code: '123456', status: 'playing' },
    me: { openid: 'B', state: 'left' }
  });
  api.call = async () => {
    throw Object.assign(new Error('gone'), { code: 'ERR_ROOM_NOT_FOUND' });
  };
  toast.show = (text) => toasts.push(text);
  inst.backHome = (delay) => homeCalls.push(delay);
  try {
    await inst.maybeRejoin();
    assert.strictEqual(toasts.length, 1);
    assert.match(toasts[0], /已解散/);
    assert.deepStrictEqual(homeCalls, [600]);
  } finally {
    store.get = origGet;
    api.call = origCall;
    toast.show = origShow;
  }
});

test('自愈接线：onLoad / reload / onShow 均接 maybeRejoin；超时手动重试窗已在 wxml 接线', () => {
  const src = fs.readFileSync(path.join(MP, 'pages/room/room.js'), 'utf8');
  const onShowBody = /onShow\(\)\s*\{([^}]*)\}/.exec(src);
  assert.ok(onShowBody, 'room.js 缺少 onShow');
  assert.match(onShowBody[1], /maybeRejoin/, 'onShow 必须尝试自愈（经节流的 maybeRejoin）');
  assert.ok(!/room\.join/.test(onShowBody[1]), 'onShow 不得直接调 room.join（节流在 maybeRejoin 内）');
  const onLoadBody = /onLoad\(query\)\s*\{([\s\S]*?)\n  \},/.exec(src);
  assert.ok(onLoadBody, 'room.js 缺少 onLoad');
  assert.match(onLoadBody[1], /maybeRejoin/);
  const reloadBody = /reload\(\)\s*\{([\s\S]*?)\n  \},/.exec(src);
  assert.ok(reloadBody, 'room.js 缺少 reload');
  assert.match(reloadBody[1], /maybeRejoin/);

  // 手动重试窗：dialog 接线 + 处理函数存在（ui-smoke 亦会校验 handler）
  const roomWxml = fs.readFileSync(path.join(MP, 'pages/room/room.wxml'), 'utf8');
  assert.match(roomWxml, /visible="\{\{rejoinVisible\}\}"/);
  assert.match(roomWxml, /bind:confirm="rejoinRetry"/);
  assert.match(roomWxml, /bind:cancel="rejoinLater"/);
  assert.match(roomWxml, /你已离开该房间，是否重新加入？/);
  assert.match(roomWxml, /confirmText="重新加入"/);
  assert.match(roomWxml, /cancelText="稍后"/);
  const room = load('pages/room/room.js');
  for (const m of ['maybeRejoin', 'tryRejoin', 'showRejoinRetry', 'rejoinRetry', 'rejoinLater', 'clearRejoinTimer']) {
    assert.strictEqual(typeof room[m], 'function', `room.${m} 缺失`);
  }
  assert.strictEqual(room.data.rejoinVisible, false, '手动重试窗默认关闭');
});

// ── 4b. T56 切回自愈：onShow 也尝试，但受「最多 2 次 + 间隔 ≥10s」节流
test('切回自愈节流：onShow 触发一次 join；10s 内再次 onShow 不触发；超间隔才再试；累计上限 2 次', async () => {
  const inst = pageInstance();
  inst._rejoinTimeoutMs = 50;
  const joins = [];
  const origGet = store.get;
  const origRefresh = store.refresh;
  const origCall = api.call;
  store.get = () => leftState();
  store.refresh = async () => {};
  api.call = async (action, payload) => {
    if (action === 'room.join') joins.push(payload.code);
    return { isMember: true };
  };
  try {
    await inst.maybeRejoin(); // onLoad 首发 = 第 1 次
    assert.deepStrictEqual(joins, ['123456']);
    await inst.onShow(); // 首次 onShow：距首发 <10s → 节流
    assert.deepStrictEqual(joins, ['123456'], '10 秒内的切回不得重复尝试');
    inst._rejoinAt -= 11000; // 模拟已过 10 秒
    await inst.onShow(); // 第 2 次（达到上限）
    assert.deepStrictEqual(joins, ['123456', '123456']);
    assert.strictEqual(inst._rejoinCount, 2);
    inst._rejoinAt -= 11000; // 再等 10 秒
    await inst.onShow();
    assert.deepStrictEqual(joins, ['123456', '123456'], '自动尝试上限 2 次后不得再试');
    assert.strictEqual(inst._rejoinTried, true);
  } finally {
    store.get = origGet;
    store.refresh = origRefresh;
    api.call = origCall;
  }
});

test('切回自愈成功即静默收尾：me 变 active 后 onShow 不再尝试、全程无 toast', async () => {
  const inst = pageInstance();
  inst._rejoinTimeoutMs = 50;
  const joins = [];
  const toasts = [];
  let state = leftState();
  const origGet = store.get;
  const origRefresh = store.refresh;
  const origCall = api.call;
  const origShow = toast.show;
  const origError = toast.error;
  store.get = () => state;
  store.refresh = async () => {};
  api.call = async (action, payload) => {
    joins.push(payload.code);
    // 模拟服务端 join 成功后的快照
    state = {
      room: { _id: 'r1', code: '123456', status: 'playing' },
      me: { openid: 'B', state: 'active' }
    };
    return { isMember: true };
  };
  toast.show = (t) => toasts.push(t);
  toast.error = (e) => toasts.push(e);
  try {
    await inst.maybeRejoin();
    assert.deepStrictEqual(joins, ['123456']);
    assert.deepStrictEqual(toasts, [], '自动自愈成功必须无感（不弹 toast）');
    inst._rejoinAt -= 11000;
    await inst.onShow();
    assert.deepStrictEqual(joins, ['123456'], '已 active 后切回不得再 join');
  } finally {
    store.get = origGet;
    store.refresh = origRefresh;
    api.call = origCall;
    toast.show = origShow;
    toast.error = origError;
  }
});

// ── 4c. T56 超时 → 手动重试窗
test('超时（3s 未返回）→ 弹手动重试窗；「稍后」后不再自动尝试，迟到结果静默', async () => {
  const inst = pageInstance();
  inst._rejoinTimeoutMs = 5;
  const joins = [];
  const toasts = [];
  const gate = deferred();
  let refreshed = 0;
  const origGet = store.get;
  const origRefresh = store.refresh;
  const origCall = api.call;
  const origShow = toast.show;
  const origError = toast.error;
  store.get = () => leftState();
  store.refresh = async () => {
    refreshed += 1;
  };
  api.call = () => {
    joins.push('join');
    return gate.promise; // 悬挂：模拟网络慢/请求不返回
  };
  toast.show = (t) => toasts.push(t);
  toast.error = (e) => toasts.push(e);
  try {
    const pending = inst.maybeRejoin();
    await sleep(30);
    assert.strictEqual(inst.data.rejoinVisible, true, '3 秒超时后必须弹出手动重试窗');
    assert.strictEqual(inst._rejoinPending, false, '悬挂时必须释放锁，允许用户手动重试');
    inst.rejoinLater();
    assert.strictEqual(inst._rejoinGaveUp, true);
    assert.strictEqual(inst.data.rejoinVisible, false);

    inst._rejoinAt -= 11000;
    await inst.onShow();
    assert.strictEqual(joins.length, 1, '「稍后」后切回不得再自动尝试');

    gate.release({}); // 迟到成功
    await pending;
    assert.strictEqual(inst.data.rejoinVisible, false, '作废轮次的迟到结果不得再弹窗');
    assert.strictEqual(refreshed, 0, '作废轮次的迟到结果不得再 refresh');
    assert.deepStrictEqual(toasts, [], '作废轮次的迟到结果不得 toast');
  } finally {
    store.get = origGet;
    store.refresh = origRefresh;
    api.call = origCall;
    toast.show = origShow;
    toast.error = origError;
  }
});

test('超时后「重新加入」：再次调用 room.join 并刷新（不受自动次数限制，仍防重复）', async () => {
  const inst = pageInstance();
  inst._rejoinTimeoutMs = 5;
  const joins = [];
  const gate = deferred();
  let refreshed = 0;
  const origGet = store.get;
  const origRefresh = store.refresh;
  const origCall = api.call;
  store.get = () => leftState();
  store.refresh = async () => {
    refreshed += 1;
  };
  api.call = (action, payload) => {
    joins.push(payload.code);
    if (joins.length === 1) return gate.promise; // 首轮悬挂
    return Promise.resolve({ isMember: true });
  };
  try {
    const pending = inst.maybeRejoin();
    await sleep(30);
    assert.strictEqual(inst.data.rejoinVisible, true);

    await inst.rejoinRetry();
    assert.deepStrictEqual(joins, ['123456', '123456'], '手动重试必须再发起一次 join');
    assert.strictEqual(refreshed, 1, '手动重试成功后必须 refresh');
    assert.strictEqual(inst._rejoinCount, 1, '手动重试不得计入自动次数');
    assert.strictEqual(inst.data.rejoinVisible, false);

    gate.release({}); // 首轮迟到返回
    await pending;
    assert.strictEqual(refreshed, 1, '首轮作废后不得二次刷新');
  } finally {
    store.get = origGet;
    store.refresh = origRefresh;
    api.call = origCall;
  }
});

test('onShow 在非 left 态零副作用：active / settling / dissolving / 无快照均不 join', async () => {
  const inst = pageInstance();
  inst._rejoinTimeoutMs = 50;
  const calls = [];
  const origGet = store.get;
  const origRefresh = store.refresh;
  const origCall = api.call;
  store.refresh = async () => {};
  api.call = async (action) => {
    calls.push(action);
    return {};
  };
  try {
    for (const state of [
      { room: { _id: 'r1', code: '123456', status: 'playing' }, me: { openid: 'B', state: 'active' } },
      { room: { _id: 'r1', code: '123456', status: 'settling' }, me: { openid: 'B', state: 'left' } },
      { room: { _id: 'r1', code: '123456', status: 'dissolving' }, me: { openid: 'B', state: 'left' } },
      { room: null, me: null }
    ]) {
      store.get = () => state;
      await inst.onShow();
    }
    assert.deepStrictEqual(calls, []);
    assert.strictEqual(inst._rejoinCount, 0, '未尝试时不得计入自动次数');
    assert.strictEqual(inst.data.rejoinVisible, false, '非 left 态不得弹重试窗');
  } finally {
    store.get = origGet;
    store.refresh = origRefresh;
    api.call = origCall;
  }
});

// ── 5. 到期文案：与新规则（24 小时到期 + 1 小时宽限后强制解散）一致
test('到期文案与新规则一致：不再出现「到期即解散 / 48 小时 / 续期一次」旧口径', () => {
  const files = ['utils/notice.js', 'pages/about/about.wxml', 'pages/home/home.wxml', 'pages/room/room.js'];
  for (const rel of files) {
    const src = fs.readFileSync(path.join(MP, rel), 'utf8');
    assert.ok(!/到期即解散/.test(src), `${rel} 仍含「到期即解散」`);
    assert.ok(!/48\s*小时/.test(src), `${rel} 仍含 48 小时口径`);
    assert.ok(!/到期时解散|到期将解散/.test(src), `${rel} 仍含「到期即解散」变体`);
    assert.ok(!/续期一次/.test(src), `${rel} 仍含「续期一次」旧口径`);
  }
  const notice = fs.readFileSync(path.join(MP, 'utils/notice.js'), 'utf8');
  assert.match(notice, /24 小时有效，到期后 1 小时内无人续期将自动解散/);
  assert.match(notice, /到期后 1 小时内无人续期或续期未通过/);
  const about = fs.readFileSync(path.join(MP, 'pages/about/about.wxml'), 'utf8');
  assert.match(about, /到期后 1 小时内无人续期将自动解散/);
  const roomSrc = fs.readFileSync(path.join(MP, 'pages/room/room.js'), 'utf8');
  assert.match(roomSrc, /到期后 1 小时内自动解散/);
});
