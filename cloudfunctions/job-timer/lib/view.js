/* AUTO-GENERATED from packages/cloud-lib/view.js — DO NOT EDIT */
/* 房间聚合视图（room.get / 结算结果 / 批次窗口共用） */
'use strict';

const C = require('../core/constants');
const time = require('../core/time');
const label = require('../core/label');
const revokeCore = require('../core/revoke');
const { isDocNotFound } = require('./db');
const { computePermissions, isOnline } = require('./guard');

const { RECORD_STATUS, BATCH_STATUS, MEMBER_STATE } = C;

function sortMembers(members, meOpenid) {
  const rank = (m) => {
    if (m.isOwner) return 0;
    if (m.openid === meOpenid) return 1;
    if (m.state === MEMBER_STATE.LEFT) return 3;
    return 2;
  };
  return members.slice().sort((a, b) => {
    const d = rank(a) - rank(b);
    if (d !== 0) return d;
    return (a.joinedAt || 0) - (b.joinedAt || 0);
  });
}

function publicRoom(room, labels) {
  return {
    roomId: room._id,
    code: room.code,
    settleMode: room.settleMode,
    unitPriceCents: room.unitPriceCents,
    status: room.status,
    ownerOpenid: room.ownerOpenid,
    memberCount: room.memberCount,
    createdAt: room.createdAt,
    expiresAt: room.expiresAt,
    hardExpiresAt: room.hardExpiresAt,
    renewState: room.renewState,
    ownerDissolveCooldownUntil: room.ownerDissolveCooldownUntil || null,
    settledAt: room.settledAt || null,
    settleExpiresAt: room.settleExpiresAt || null,
    disbandedAt: room.disbandedAt || null,
    disbandReason: room.disbandReason || null,
    pending: room.pending,
    labels
  };
}

function publicMember(m, meOpenid, onlineSet) {
  return {
    openid: m.openid,
    nickName: m.nickName,
    avatarFileID: m.avatarFileID || null,
    isOwner: !!m.isOwner,
    netScore: m.netScore || 0,
    state: m.state,
    online: onlineSet.has(m.openid),
    isMe: m.openid === meOpenid,
    joinedAt: m.joinedAt || null
  };
}

/**
 * 房间聚合快照
 * @param {object} db
 * @param {object} room
 * @param {string} openid
 * @param {object} [opts] {recordLimit, onlyMine}
 */
async function buildRoomView(db, room, openid, opts) {
  const o = opts || {};
  const now = time.now();
  const [membersRes, presenceRes, recordsRes, batchesRes, countRes] = await Promise.all([
    db.collection('room_members').where({ roomId: room._id }).limit(100).get(),
    db.collection('room_presence').where({ roomId: room._id }).limit(100).get(),
    db
      .collection('records')
      .where({ roomId: room._id })
      .orderBy('seq', 'desc')
      .limit(o.recordLimit || 50)
      .get(),
    db.collection('batches').where({ roomId: room._id }).limit(20).get(),
    db.collection('records').where({ roomId: room._id }).count()
  ]);

  const members = (membersRes && membersRes.data) || [];
  const presence = (presenceRes && presenceRes.data) || [];
  const records = (recordsRes && recordsRes.data) || [];
  const batches = (batchesRes && batchesRes.data) || [];
  const onlineSet = new Set(presence.filter((p) => isOnline(p, now)).map((p) => p.openid));
  const me = members.find((m) => m.openid === openid) || null;
  const unit = revokeCore.latestUnit(records, batches);

  const labels = label.roomLabels(room, { hasActiveBatch: !!room.activeBatchId, now }).map((l) => l.text);
  const permissions = computePermissions({ room, me, members, presence, now, records, batches });

  let activeBatch = null;
  if (room.activeBatchId) {
    activeBatch = batches.find((b) => b._id === room.activeBatchId) || null;
    if (activeBatch && activeBatch.status === BATCH_STATUS.COLLECTING) {
      activeBatch = buildBatchView(activeBatch, members);
    }
  }

  const sorted = sortMembers(members, openid).map((m) => publicMember(m, openid, onlineSet));

  return {
    room: publicRoom(room, labels),
    me: me
      ? {
          openid: me.openid,
          isOwner: !!me.isOwner,
          state: me.state,
          netScore: me.netScore || 0,
          online: onlineSet.has(me.openid)
        }
      : null,
    members: sorted,
    records,
    recordCount: (countRes && countRes.total) || 0,
    batches: batches.map((b) => ({
      batchId: b._id,
      status: b.status,
      createdAt: b.createdAt,
      closeTrigger: b.closeTrigger || null,
      creditTotal: b.creditTotal || 0,
      debitTotal: b.debitTotal || 0,
      entries: b.entries || [],
      matchings: b.matchings || [],
      noWinOpenids: b.noWinOpenids || []
    })),
    recordsHasMore: records.length >= (o.recordLimit || 50),
    activeBatch,
    latestUnit: unit
      ? { type: unit.type, recordIds: unit.recordIds, batchId: unit.batchId, unitSeq: unit.unitSeq }
      : null,
    onlineCount: onlineSet.size,
    permissions,
    serverTime: now
  };
}

/** 批次视图：参与人状态 + 合计（收集期窗口） */
function buildBatchView(batch, members) {
  const nameOf = {};
  for (const m of members || []) nameOf[m.openid] = m;
  const byOpenid = {};
  for (const e of batch.entries || []) byOpenid[e.openid] = e;
  const participants = (members || [])
    .filter((m) => m.state === MEMBER_STATE.ACTIVE)
    .map((m) => {
      const e = byOpenid[m.openid];
      let state = 'waiting';
      if (e) state = 'input';
      else if ((batch.noWinOpenids || []).indexOf(m.openid) >= 0) state = 'no_win';
      return {
        openid: m.openid,
        nickName: m.nickName,
        state,
        direction: e ? e.direction : null,
        amount: e ? e.amount : 0,
        isMe: false
      };
    })
    .sort((a, b) => {
      const rank = (p) => (p.state === 'input' ? 0 : p.state === 'no_win' ? 1 : 2);
      const d = rank(a) - rank(b);
      if (d !== 0) return d;
      return 0;
    });

  return {
    batchId: batch._id,
    status: batch.status,
    initiatorOpenid: batch.initiatorOpenid,
    createdAt: batch.createdAt,
    deadlineAt: batch.deadlineAt,
    creditTotal: batch.creditTotal || 0,
    debitTotal: batch.debitTotal || 0,
    diff: batch.diff || 0,
    entries: batch.entries || [],
    noWinOpenids: batch.noWinOpenids || [],
    matchings: batch.matchings || [],
    participants,
    nameOf
  };
}

/** 待确认收取中「我应付」的记录（付款方模态） */
async function pendingChargesForPayer(db, roomId, openid) {
  const res = await db
    .collection('records')
    .where({ roomId, status: RECORD_STATUS.PENDING_CONFIRM })
    .limit(50)
    .get();
  return ((res && res.data) || []).filter((r) => r.type === 'charge' && r.fromOpenid === openid);
}

/** 待确认收取中「我发起」的记录（发起人可取消） */
async function pendingChargesByCreator(db, roomId, openid) {
  const res = await db
    .collection('records')
    .where({ roomId, status: RECORD_STATUS.PENDING_CONFIRM })
    .limit(50)
    .get();
  return ((res && res.data) || []).filter((r) => r.type === 'charge' && r.creatorOpenid === openid);
}

module.exports = {
  buildRoomView,
  buildBatchView,
  pendingChargesForPayer,
  pendingChargesByCreator,
  publicRoom,
  publicMember,
  sortMembers
};
