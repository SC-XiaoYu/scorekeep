/* 房间客户端状态机：快照 + watch 增量 + 轮询降级（开发文档 6.4）
 * 页面只渲染 store，不做业务判断。
 */
'use strict';

const api = require('./api');
const format = require('../utils/format');
const prefs = require('../utils/settings');
const label = require('../core/label');
const { watchRoom } = require('./watch');
const { SYNC_MODE, SYNC_POLL_MS } = require('../config');

const st = {
  phase: 'idle',
  conn: 'on',
  room: null,
  me: null,
  members: [],
  records: [],
  batches: [],
  activeBatch: null,
  latestUnit: null,
  permissions: {},
  groups: [],
  labels: [],
  onlineCount: 0,
  recordCount: 0,
  recordsHasMore: false,
  onlyMine: false,
  pendingCharge: null,
  error: null
};

let listeners = [];
let roomId = null;
let watcher = null;
let pollTimer = null;
let refreshTimer = null;
let refreshing = false;
let disposed = false;
let reconnectAttempts = 0;

function subscribe(fn) {
  listeners.push(fn);
  return function off() {
    listeners = listeners.filter((x) => x !== fn);
  };
}

function emit() {
  for (const fn of listeners) {
    try {
      fn(st);
    } catch (e) {
      console.error('[store] listener error', e);
    }
  }
}

function nameResolver() {
  const me = st.me && st.me.openid;
  const map = {};
  for (const m of st.members) map[m.openid] = m.nickName;
  return (oid) => (oid === me ? '我' : map[oid] || '玩家');
}

function invalidTypeOf(r) {
  if (!r) return '';
  if (r.status === 'unbalanced_cancelled') return 'unbalanced';
  if (r.status === 'revoked') return 'revoked';
  if (r.type === 'charge' && (r.status === 'rejected' || r.status === 'cancelled')) return 'charge_invalid';
  if (r.status === 'rejected' || r.status === 'cancelled') return 'other';
  return '';
}

/** 批次分组初始结构（组头壳与正常分组共用，避免字段漂移） */
function batchGroupOf(batchId, batchById, now) {
  const batch = batchById[batchId] || {};
  return {
    type: 'batch',
    batchId,
    records: [],
    status: batch.status || 'balanced',
    creditTotal: batch.creditTotal || 0,
    debitTotal: batch.debitTotal || 0,
    diff: batch.diff || 0,
    timeText: format.timeText(batch.closedAt || batch.createdAt, now),
    matchings: batch.matchings || [],
    closeTrigger: batch.closeTrigger || null,
    canRevoke: false
  };
}

function decorate() {
  const now = Date.now() + api.clockOffset();
  const meOpenid = st.me ? st.me.openid : '';
  const nameOf = nameResolver();
  const batchById = {};
  for (const b of st.batches || []) batchById[b._id || b.batchId] = b;
  const revoke = (st.room && st.room.pending && st.room.pending.revoke) || null;
  const revokeIds = (revoke && revoke.targetIds) || [];
  const latest = st.latestUnit || {};
  // S5：记录「来源去向」默认展开（默认 false → 组件行为与旧版一致）
  const expandDefault = prefs.expandRecordDetails();

  st.members = (st.members || []).map((m) =>
    Object.assign({}, m, {
      scoreText: format.score(m.netScore),
      scoreClass: format.scoreClass(m.netScore),
      avatarColor: format.avatarColor(m.openid || m.nickName),
      avatarText: format.avatarText(m.nickName),
      isLeave: m.state === 'left'
    })
  );

  st.records = (st.records || []).map((r) => {
    const pendingRevoke = revokeIds.indexOf(r._id) >= 0;
    const batch = r.batchId ? batchById[r.batchId] || null : null;
    // S3：撤回待确认优先于账平/待对账（纯函数 label.recordRowStatus）
    const meta = label.recordRowStatus(r, { batch, revokePending: pendingRevoke });
    // 不指定收付用「我 付/收」表达，避免「应收/应付」与金额方向混淆
    const mainText =
      r.type === 'unspecified'
        ? `${nameOf(r.creatorOpenid)} ${r.direction === 'credit' ? '收' : '付'} ${r.amount} 分`
        : label.recordMainText(r, meOpenid, nameOf);
    const amountMatch = mainText.match(/^(.*?)(\d+)\s*分$/);
    let amountClass = '';
    if (r.type === 'unspecified') amountClass = r.direction === 'credit' ? 'pos' : 'neg';
    else if (r.toOpenid === meOpenid) amountClass = 'pos';
    else if (r.fromOpenid === meOpenid) amountClass = 'neg';
    const item = Object.assign({}, r, {
      mainText,
      mainPrefix: amountMatch ? amountMatch[1] : mainText,
      statusText: meta.text,
      tone: meta.tone,
      strike: meta.strike,
      // S3：撤回期间在行内追加「我 ±N」（回退量符号与后端一致）
      revokeMineText: pendingRevoke ? label.revokeMineText(revoke.affected, meOpenid) : '',
      timeText: format.timeText(r.createdAt, now),
      amountText: amountMatch ? `${amountMatch[2]} 分` : '',
      amountClass,
      expandDefault
    });
    item.canRevoke =
      !!st.permissions.canRevoke &&
      latest.type === 'record' &&
      (latest.recordIds || []).length === 1 &&
      latest.recordIds[0] === r._id;
    item.needMyConfirm =
      r.type === 'charge' &&
      r.status === 'pending_confirm' &&
      r.fromOpenid === meOpenid &&
      st.room &&
      st.room.status === 'playing';
    item.canCancelCharge =
      r.type === 'charge' &&
      r.status === 'pending_confirm' &&
      r.creatorOpenid === meOpenid &&
      r.toOpenid === meOpenid;
    let details = [];
    if (r.type === 'unspecified' && r.batchId && r.status === 'effective') {
      const batch = batchById[r.batchId];
      const matchings = (batch && batch.matchings) || [];
      details = matchings
        .filter((m) => (r.direction === 'credit' ? m.toOpenid === r.creatorOpenid : m.fromOpenid === r.creatorOpenid))
        .map((m) => {
          const other = r.direction === 'credit' ? m.fromOpenid : m.toOpenid;
          return `${nameOf(other)} ${m.amount} 分`;
        });
    }
    item.details = details;
    item.batchLabel = r.batchId ? '对账' : '';
    return item;
  });

  const hideInvalid = prefs.hideInvalid();
  const shownInvalid = hideInvalid ? prefs.showInvalidTypes() : [];
  // 整批已撤回映射：必须在按设置过滤「之前」算 —— 否则整批 revoked 被隐藏后组头与记录一起消失，
  // 「本次对账 · 已撤回」（PRD 4.8.4）默认不可达。只标记「批内记录全部 revoked」的批次。
  const batchAllRevoked = Object.create(null);
  for (const r of st.records) {
    if (!r.batchId) continue;
    batchAllRevoked[r.batchId] = batchAllRevoked[r.batchId] !== false && r.status === 'revoked';
  }
  st.records = st.records.filter((r) => {
    if (!hideInvalid) return true;
    const type = invalidTypeOf(r);
    return !type || shownInvalid.indexOf(type) >= 0;
  });

  // 批次分组：同批记录归为一组（最新在前）
  let groups = [];
  const groupIndex = {};
  for (const r of st.records) {
    if (r.batchId) {
      if (groupIndex[r.batchId] === undefined) {
        const g = batchGroupOf(r.batchId, batchById, now);
        g.canRevoke = !!st.permissions.canRevoke && latest.type === 'batch' && latest.batchId === r.batchId;
        groupIndex[r.batchId] = groups.length;
        groups.push(g);
      }
      groups[groupIndex[r.batchId]].records.push(r);
    } else {
      groups.push({ type: 'record', key: 'r_' + r._id, record: r });
    }
  }

  // 整批已撤回但批内记录全部被设置隐藏：保留仅组头壳，保证「本次对账 · 已撤回」可达（不改单笔隐藏语义）
  for (const batchId of Object.keys(batchAllRevoked)) {
    if (!batchAllRevoked[batchId] || groupIndex[batchId] !== undefined) continue;
    const shell = batchGroupOf(batchId, batchById, now);
    shell.records = [];
    shell.shell = true;
    // 全批已撤回的记录不再是「最近一笔」，组头不提供撤回入口
    shell.canRevoke = false;
    groupIndex[batchId] = groups.length;
    groups.push(shell);
  }

  // 组头元数据（S3）：撤回影响范围 / 全批已撤回（PRD 4.8.4）；纯函数 label.recordGroupMeta
  for (const g of groups) {
    if (g.type !== 'batch') continue;
    // 批次文档缺失时按账平兜底，保持与 g.status 默认值一致（不让标题落到「收集中」）
    const batch = batchById[g.batchId] || { status: 'balanced' };
    const allRevoked = g.records.length
      ? g.records.every((r) => r.status === 'revoked')
      : batchAllRevoked[g.batchId] === true;
    const targetsGroup =
      !!revoke && (revoke.targetIds || []).some((id) => g.records.some((rec) => rec._id === id));
    const meta = label.recordGroupMeta(batch, {
      allRevoked,
      revokeScope: targetsGroup ? revoke : null,
      now
    });
    g.title = meta.title;
    g.tone = meta.tone;
    g.allRevoked = meta.allRevoked;
    g.revokeLine = meta.revokeLine;
    g.revokePeople = meta.revokePeople;
    g.revokeAmount = meta.revokeAmount;
    // 组头壳专用提示：记录被设置隐藏时说明原因与出路（不改变单笔记录的既有隐藏语义）
    g.hiddenHint = g.shell && meta.allRevoked ? '记录已按设置隐藏，可在设置中显示已撤回' : '';
  }
  st.groups = groups;

  st.labels = (st.room && st.room.labels) || [];
  st.statusTags = st.room
    ? label.roomLabels(st.room, { hasActiveBatch: !!st.room.activeBatchId, now })
    : [];
  st.settleModeText = st.room ? label.settleModeText(st.room) : '';
  st.pendingText = [];
  if (st.room) {
    const p = st.room.pending || {};
    if (st.room.status === 'playing') {
      if (p.charge && p.charge.count > 0) st.pendingText.push(`待确认收取 ${p.charge.count} 笔`);
      if (st.room.activeBatchId) st.pendingText.push('待对账');
      if (p.revoke) st.pendingText.push('待撤回确认');
      if (p.settlement) st.pendingText.push('结算待确认');
    }
  }
  st.pendingCharge = st.room && st.room.status === 'playing' ? st.pendingCharge : null;
  if (!st.pendingCharge && st.room && st.room.status === 'playing') {
    st.pendingCharge =
      st.records.find(
        (r) => r.type === 'charge' && r.status === 'pending_confirm' && r.fromOpenid === meOpenid
      ) || null;
  }

  if (st.activeBatch && st.activeBatch.participants) {
    st.activeBatch.participants = st.activeBatch.participants.map((p) =>
      Object.assign({}, p, {
        isMe: p.openid === meOpenid,
        avatarColor: format.avatarColor(p.openid || p.nickName),
        avatarText: format.avatarText(p.nickName),
        stateText:
          p.state === 'input'
            ? `${p.direction === 'credit' ? '应收' : '应付'} ${p.amount}`
            : p.state === 'no_win'
              ? '无输赢'
              : '待输入'
      })
    );
  }
}

function applySnapshot(data) {
  st.room = data.room;
  st.me = data.me;
  st.members = data.members || [];
  st.records = data.records || [];
  st.batches = data.batches || [];
  st.activeBatch = data.activeBatch || null;
  st.latestUnit = data.latestUnit || null;
  st.permissions = data.permissions || {};
  st.onlineCount = data.onlineCount || 0;
  st.recordCount = data.recordCount || 0;
  st.recordsHasMore = !!data.recordsHasMore;
  st.pendingCharge = data.pendingCharge || null;
  decorate();
}

async function refresh() {
  if (!roomId || disposed) return;
  if (refreshing) return;
  refreshing = true;
  try {
    const data = await api.call('room.get', { roomId });
    applySnapshot(data);
    // 刷新时保持「只看自己」筛选，避免 50 条全量覆盖筛选结果（CR-19）
    if (st.onlyMine) {
      try {
        const filtered = await api.call('record.list', { roomId, onlyMine: true, limit: 50 });
        st.records = filtered.list || [];
        st.recordsHasMore = !!filtered.nextBeforeSeq;
        decorate();
      } catch (e) {
        // 保留已应用的快照
      }
    }
    st.phase = 'ready';
    st.conn = 'on';
    st.error = null;
    reconnectAttempts = 0;
  } catch (e) {
    if (e && (e.code === 'ERR_ROOM_DISBANDED' || e.code === 'ERR_ROOM_NOT_FOUND')) {
      st.phase = 'closed';
      st.error = e;
    } else {
      st.error = e;
      if (!st.room) st.phase = 'error';
    }
  } finally {
    refreshing = false;
    emit();
  }
}

function stopSync() {
  if (watcher) {
    try {
      watcher.close();
    } catch (e) {
      // ignore
    }
    watcher = null;
  }
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
  if (refreshTimer) {
    clearTimeout(refreshTimer);
    refreshTimer = null;
  }
}

function startWatch() {
  if (disposed || !roomId) return;
  stopSync();
  const cursor = (st.records || []).reduce((m, r) => Math.max(m, r.seq || 0), 0);
  watcher = watchRoom(roomId, cursor, {
    onRoom: (doc) => {
      if (!doc) return;
      if (doc.isDeleted) {
        st.phase = 'closed';
        emit();
        return;
      }
      st.room = doc;
      scheduleRefresh();
    },
    onMembers: () => scheduleRefresh(),
    onRecords: () => scheduleRefresh(),
    onBatches: () => scheduleRefresh(),
    onError: () => {
      st.conn = 'reconnecting';
      emit();
      reconnectWatch();
    }
  });
  st.conn = 'on';
}

function scheduleRefresh() {
  if (refreshTimer) return;
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    refresh();
  }, 180);
}

function reconnectWatch() {
  if (disposed) return;
  if (watcher) {
    try {
      watcher.close();
    } catch (e) {
      // ignore
    }
    watcher = null;
  }
  reconnectAttempts += 1;
  const delay = Math.min(15000, 1000 * Math.pow(2, reconnectAttempts - 1));
  setTimeout(() => {
    if (disposed) return;
    refresh().then(() => {
      if (reconnectAttempts <= 6 && SYNC_MODE === 'watch') startWatch();
      else startPoll();
    });
  }, delay);
}

function startPoll() {
  if (disposed) return;
  if (pollTimer) return;
  stopSync();
  st.conn = 'polling';
  emit();
  pollTimer = setInterval(() => refresh(), SYNC_POLL_MS);
}

async function init(id) {
  stopSync();
  roomId = id;
  disposed = false;
  reconnectAttempts = 0;
  st.phase = 'loading';
  st.room = null;
  st.error = null;
  emit();
  await refresh();
  if (st.phase === 'closed') return;
  if (SYNC_MODE === 'watch' && wx.cloud) startWatch();
  else startPoll();
}

function destroy() {
  disposed = true;
  stopSync();
  roomId = null;
  listeners = [];
}

async function setOnlyMine(flag) {
  st.onlyMine = !!flag;
  try {
    const data = await api.call('record.list', { roomId, onlyMine: st.onlyMine, limit: 50 });
    st.records = data.list || [];
    st.recordsHasMore = !!data.nextBeforeSeq;
    decorate();
  } catch (e) {
    // 保留原列表
  }
  emit();
}

async function loadMore() {
  if (!st.records.length) return false;
  const beforeSeq = st.records.reduce((m, r) => Math.min(m, r.seq), Infinity);
  try {
    const data = await api.call('record.list', {
      roomId,
      onlyMine: st.onlyMine,
      beforeSeq,
      limit: 50
    });
    const exist = new Set(st.records.map((r) => r._id));
    const more = (data.list || []).filter((r) => !exist.has(r._id));
    if (!more.length) return false;
    st.records = st.records.concat(more);
    st.recordsHasMore = !!data.nextBeforeSeq;
    decorate();
    emit();
    return true;
  } catch (e) {
    return false;
  }
}

async function run(action, payload) {
  const data = await api.call(action, Object.assign({ roomId }, payload || {}));
  await refresh();
  return data;
}

function get() {
  return st;
}

module.exports = { init, refresh, destroy, subscribe, run, get, setOnlyMine, loadMore, decorate };
