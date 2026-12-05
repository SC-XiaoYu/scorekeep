/* T48 客户端回归：退房后重进自愈 + per-room 状态卫生 + 到期文案口径
 * 覆盖用户裁决：
 *   1. 已退出房间再次进入 → 房间页自动 room.join 恢复记账权限（单次、不循环）；
 *   2. 「只看自己」不跨房间/不跨重进保留；
 *   3. 到期文案与「24 小时到期 + 1 小时宽限后强制解散」一致。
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
  return Object.assign({}, page, {
    data: Object.assign({}, page.data, { roomId: 'r1' }),
    setData(patch) {
      Object.assign(this.data, patch);
    }
  });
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

test('onShow 刷新不触发自愈，只有 onLoad / reload 接线', () => {
  const src = fs.readFileSync(path.join(MP, 'pages/room/room.js'), 'utf8');
  const onShowBody = /onShow\(\)\s*\{([^}]*)\}/.exec(src);
  assert.ok(onShowBody, 'room.js 缺少 onShow');
  assert.ok(!/maybeRejoin/.test(onShowBody[1]), 'onShow 不得重新尝试自愈');
  const onLoadBody = /onLoad\(query\)\s*\{([\s\S]*?)\n  \},/.exec(src);
  assert.ok(onLoadBody, 'room.js 缺少 onLoad');
  assert.match(onLoadBody[1], /maybeRejoin/);
  const reloadBody = /reload\(\)\s*\{([\s\S]*?)\n  \},/.exec(src);
  assert.ok(reloadBody, 'room.js 缺少 reload');
  assert.match(reloadBody[1], /maybeRejoin/);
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
