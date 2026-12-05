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

/** R1：行内「对账」标签后的第二个标签只放批次态（与第二行状态文字去重） */
const BATCH_STATE_TAGS = ['账平', '待对账', '撤回待确认'];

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

/** 批次文档缺失时的兜底：用组内「不指定收付」记录还原 entries，保证组头人称净变化可算 */
function fallbackBatchOfGroup(group) {
  const records = (group && group.records) || [];
  const first = records[0] || {};
  return {
    status: 'balanced',
    createdAt: first.createdAt,
    entries: records
      .filter((r) => r && r.type === 'unspecified' && r.creatorOpenid)
      .map((r) => ({ openid: r.creatorOpenid, direction: r.direction, amount: r.amount }))
  };
}

/**
 * 组头第二行状态（R1）：撤回待确认 > 已撤回 > 可见记录的非生效状态 > 已生效。
 * 批次态「账平 / 待对账」改由行内 tags 承载，第二行只放记录自身状态（与样板「HH:mm · 已生效」同口径）。
 */
function groupStatusText(records, revokeIds) {
  const list = records || [];
  const ids = revokeIds || [];
  if (list.some((r) => ids.indexOf(r._id) >= 0)) return '撤回待确认';
  if (list.length && list.every((r) => r.status === 'revoked')) return '已撤回';
  const pending = list.find((r) => r.status !== 'effective');
  if (pending) return label.recordStatusMeta(pending.status, false).text;
  return '已生效';
}

/** 批次分组初始结构（批次组与单笔组共用字段，避免漂移） */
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
  // R1：组头人称要显示「该批发起者昵称」，取不到昵称时由 label 回落为「发起者」
  const nickMap = Object.create(null);
  for (const m of st.members || []) nickMap[m.openid] = m.nickName || '';
  const nicknameOf = (oid) => (oid ? nickMap[oid] || '' : '');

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
    // R1：三类行统一字段 —— 批次态「账平/待对账」由 tags 承载，第二行只放记录自身状态
    // 批内行：第二行用纯存储态（不传 revokePending），避免与 tags 里的批次态重复
    // 单笔行：无 tags 承载派生态，第二行必须用派生态，否则撤回期间看不到「撤回待确认」
    const storageMeta = label.recordStatusMeta(r.status, false);
    const rowMeta = r.batchId ? storageMeta : label.recordStatusMeta(r.status, pendingRevoke);
    const rowTimeText = format.timeText(r.createdAt, now);
    const tags = [];
    if (r.batchId) {
      tags.push('对账');
      // 第二个标签只放批次态（账平 / 待对账 / 撤回待确认）；与第二行存储态文案相同时不再重复出一枚标签
      if (BATCH_STATE_TAGS.indexOf(meta.text) >= 0 && meta.text !== storageMeta.text) tags.push(meta.text);
    }
    const amountNumber = amountMatch ? Number(amountMatch[2]) : null;
    const item = Object.assign({}, r, {
      mainText,
      mainPrefix: amountMatch ? amountMatch[1] : mainText,
      // R1 统一字段：标题前缀 / 金额 / 着色 / 标签 / 第二行（HH:mm · 状态）
      titlePrefix: amountMatch ? amountMatch[1] : mainText,
      titleAmount: amountNumber,
      tags,
      metaText: rowTimeText ? `${rowTimeText} · ${rowMeta.text}` : rowMeta.text,
      statusText: meta.text,
      tone: meta.tone,
      strike: meta.strike,
      // S3：撤回期间在行内追加「我 ±N」（回退量符号与后端一致）
      revokeMineText: pendingRevoke ? label.revokeMineText(revoke.affected, meOpenid) : '',
      timeText: rowTimeText,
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
    // 结构化展开明细（申报/来源/去向 · 指定/双方视角 · 尾注），WXML 直接遍历
    // 尾注时刻由 core 统一归一为 HH:mm（F2）：rowTimeText 跨日带 MM-DD，只影响 metaText，不影响尾注
    // 兼容字段 details = 同一份明细拍平成字符串数组（旧调用方只会看到一行一个人 → 一行一段）
    item.detailLines = label.recordDetailLines(r, {
      batch: r.batchId ? batchById[r.batchId] || null : null,
      meOpenid,
      nameOf,
      timeText: rowTimeText
    });
    item.details = item.detailLines.map((line) => (line.label ? `${line.label} ${line.text}` : line.text));
    item.batchLabel = r.batchId ? '对账' : '';
    return item;
  });

  const hideInvalid = prefs.hideInvalid();
  const shownInvalid = hideInvalid ? prefs.showInvalidTypes() : [];
  // R1：整批已撤回不再保留「仅组头壳」—— 整批记录被设置过滤后，该批整组不输出（组头壳与提示行一并移除）。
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

  // R1：整批已撤回不再保留「仅组头壳」（原 shell + hiddenHint 分支已删除）：整批记录被设置过滤时该批不出现。

  // 组头展示信息（R1 人称标题 + 时间/状态下移；S3 撤回影响范围 / 全批已撤回）
  for (const g of groups) {
    if (g.type !== 'batch') continue;
    // 批次文档缺失时按账平兜底，并用组内「不指定收付」记录还原 entries（保持人称口径可算）
    const batch = batchById[g.batchId] || fallbackBatchOfGroup(g);
    const allRevoked = g.records.length > 0 && g.records.every((r) => r.status === 'revoked');
    const targetsGroup =
      !!revoke && (revoke.targetIds || []).some((id) => g.records.some((rec) => rec._id === id));
    const meta = label.recordGroupMeta(batch, {
      allRevoked,
      revokeScope: targetsGroup ? revoke : null,
      now,
      meOpenid,
      nameOf: nicknameOf,
      timeText: g.timeText,
      statusText: groupStatusText(g.records, revokeIds)
    });
    // 组头展示字段（与记录行同名，R2 用一套 WXML 渲染）
    g.title = meta.title;
    g.titlePrefix = meta.titlePrefix;
    g.titleAmount = meta.titleAmount;
    g.amountClass = meta.amountClass;
    g.tag = meta.tag;
    g.tags = meta.tags;
    g.metaText = meta.metaText;
    g.statusText = meta.statusText;
    // 批次默认收起（不记忆展开状态，R2 直接用 collapsed 初始化）
    g.collapsed = true;
    // 撤回本批入口（仅最近一次计分单位可撤），R2 据此决定按钮是否渲染
    g.canRevokeBatch = g.canRevoke;
    g.strike = meta.allRevoked;
    g.statusTitle = meta.statusTitle;
    g.tone = meta.tone;
    g.allRevoked = meta.allRevoked;
    g.revokeLine = meta.revokeLine;
    g.revokePeople = meta.revokePeople;
    g.revokeAmount = meta.revokeAmount;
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

/**
 * 清空与「上一个房间」绑定的快照（init 时调用，避免换房/重进时闪现上一房间数据）。
 * 清：room / me / members / records / batches / activeBatch / latestUnit / permissions /
 *     groups / labels / statusTags / pendingText / pendingCharge / 计数类。
 * 复位：onlyMine（用户裁决 2：每次进房默认显示全部，筛选不跨房间保留）。
 * 保留：phase（由 init 置 loading）、conn（由 refresh/startWatch 重算），以及与房间无关的
 *      偏好（theme / hide_invalid / haptic / expandDefault 等都在 storage，不进快照）。
 */
function clearRoomState() {
  st.room = null;
  st.me = null;
  st.members = [];
  st.records = [];
  st.batches = [];
  st.activeBatch = null;
  st.latestUnit = null;
  st.permissions = {};
  st.groups = [];
  st.labels = [];
  st.statusTags = [];
  st.pendingText = [];
  st.pendingCharge = null;
  st.settleModeText = '';
  st.onlineCount = 0;
  st.recordCount = 0;
  st.recordsHasMore = false;
  st.onlyMine = false;
}

async function init(id) {
  stopSync();
  roomId = id;
  disposed = false;
  reconnectAttempts = 0;
  clearRoomState();
  st.phase = 'loading';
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
