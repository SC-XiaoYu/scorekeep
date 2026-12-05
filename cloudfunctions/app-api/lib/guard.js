/* AUTO-GENERATED from packages/cloud-lib/guard.js — DO NOT EDIT */
/* 前置校验与按钮权限（开发文档 4.3 / 6.7）
 * 服务端是唯一裁量方：permissions 只用于按钮态，不代替 guard。
 */
'use strict';

const C = require('../core/constants');
const { err } = require('./errors');
const revokeCore = require('../core/revoke');

const { ROOM_STATUS, MEMBER_STATE, ONLINE_TTL_MS } = C;

function assert(cond, code, detail) {
  if (!cond) throw err(code, detail);
}

function assertRoom(room, statuses) {
  if (!room) throw err('ERR_ROOM_NOT_FOUND');
  if (room.isDeleted) throw err('ERR_ROOM_DISBANDED');
  if (statuses && statuses.length && statuses.indexOf(room.status) === -1) {
    if (room.status === ROOM_STATUS.SETTLED) throw err('ERR_ROOM_SETTLED');
    if (room.status === ROOM_STATUS.DISSOLVING || room.status === ROOM_STATUS.SETTLING) throw err('ERR_ROOM_LOCKED');
    throw err('ERR_ROOM_LOCKED');
  }
  return room;
}

function assertActiveMember(member) {
  if (!member) throw err('ERR_NOT_MEMBER');
  if (member.state !== MEMBER_STATE.ACTIVE) throw err('ERR_ROOM_LOCKED', { reason: 'left' });
  return member;
}

function pendingChargeCount(room) {
  return (room && room.pending && room.pending.charge && room.pending.charge.count) || 0;
}

/** 撤回前置（PRD 4.8.2，顺序即错误码优先级） */
function assertNoBlockingForRevoke(room) {
  assert(!room.activeBatchId, 'ERR_PENDING_BATCH');
  assert(pendingChargeCount(room) === 0, 'ERR_PENDING_CHARGE', { n: pendingChargeCount(room) });
  assert(!room.pending.revoke, 'ERR_REVOKE_PENDING');
  assert(!room.activeSettlementId, 'ERR_PENDING_SETTLE');
  assert(!room.activeDissolveId, 'ERR_PENDING_DISSOLVE');
}

/** 结算前置（PRD 4.9.1） */
function assertNoBlockingForSettle(room, memberCount) {
  assert(memberCount >= 2, 'ERR_SETTLE_NEED_2');
  assert(!room.activeBatchId, 'ERR_PENDING_BATCH');
  assert(pendingChargeCount(room) === 0, 'ERR_PENDING_CHARGE', { n: pendingChargeCount(room) });
  assert(!room.pending.revoke, 'ERR_PENDING_REVOKE');
  assert(!room.activeSettlementId, 'ERR_PENDING_SETTLE');
  assert(!room.activeDissolveId, 'ERR_PENDING_DISSOLVE');
}

/** 解散前置（PRD 4.11.2；结算超时 24h 后豁免） */
function assertNoBlockingForDissolve(room, now) {
  assert(!room.activeBatchId, 'ERR_PENDING_BATCH');
  assert(pendingChargeCount(room) === 0, 'ERR_PENDING_CHARGE', { n: pendingChargeCount(room) });
  assert(!room.pending.revoke, 'ERR_PENDING_REVOKE');
  if (room.activeSettlementId) {
    const expired = room.settleExpiresAt && room.settleExpiresAt <= now;
    assert(expired, 'ERR_DISSOLVE_SETTLING');
  }
  assert(!room.activeDissolveId, 'ERR_PENDING_DISSOLVE');
  if (room.ownerDissolveCooldownUntil && room.ownerDissolveCooldownUntil > now) {
    const minutes = Math.ceil((room.ownerDissolveCooldownUntil - now) / 60000);
    throw err('ERR_DISSOLVE_COOLDOWN', { minutes });
  }
}

function isOnline(presence, now) {
  return !!(presence && presence.page === 'room' && now - (Number(presence.at) || 0) <= ONLINE_TTL_MS);
}

/**
 * 计算按钮权限（PRD 6.2 / 开发文档 6.7）
 */
function computePermissions(opts) {
  const { room, me, members, presence, now } = opts;
  const memberMap = {};
  for (const m of members || []) memberMap[m.openid] = m;
  const onlineSet = new Set((presence || []).filter((p) => isOnline(p, now)).map((p) => p.openid));
  const isOwner = !!me && room.ownerOpenid === me.openid;
  const active = !!me && me.state === MEMBER_STATE.ACTIVE;
  const playing = room.status === ROOM_STATUS.PLAYING;
  const pendingBatch = !!room.activeBatchId;
  const pendingCharge = pendingChargeCount(room) > 0;
  const pendingRevoke = !!(room.pending && room.pending.revoke);
  const pendingSettle = !!room.activeSettlementId;
  const pendingDissolve = !!room.activeDissolveId;
  const cooldown = !!(room.ownerDissolveCooldownUntil && room.ownerDissolveCooldownUntil > now);

  const unit = revokeCore.latestUnit(opts.records || [], opts.batches || []);
  // 口径与撤回确认一致：以「撤回回退量非零」的玩家为准（零影响玩家离场不再阻塞入口）
  let affectedOpenids = [];
  if (unit) {
    try {
      affectedOpenids = revokeCore.affectedPlayers(unit).map((x) => x.openid);
    } catch (e) {
      // 数据漂移时保守关闭入口；服务端 revoke.request 会以 ERR_STATE_DRIFT 兜底
      affectedOpenids = [];
    }
  }
  const affectedAllActive =
    affectedOpenids.length > 0 &&
    affectedOpenids.every((oid) => memberMap[oid] && memberMap[oid].state === MEMBER_STATE.ACTIVE);

  const canRevoke =
    playing &&
    active &&
    !!unit &&
    !pendingBatch &&
    !pendingCharge &&
    !pendingRevoke &&
    !pendingSettle &&
    !pendingDissolve &&
    affectedAllActive;

  const settleExpired = room.settleExpiresAt && room.settleExpiresAt <= now;

  const canDissolve =
    isOwner &&
    (room.status === ROOM_STATUS.SETTLED ||
      (playing &&
        !pendingBatch &&
        !pendingCharge &&
        !pendingRevoke &&
        !pendingDissolve &&
        (!pendingSettle || settleExpired) &&
        !cooldown));

  const memberCount = room.memberCount || (members || []).length;

  return {
    canRecord: active && playing && !pendingDissolve,
    canReconcile: active && playing && pendingBatch,
    canRevoke,
    canSettle: active && playing && memberCount >= 2 && !pendingBatch && !pendingCharge && !pendingRevoke && !pendingSettle && !pendingDissolve,
    canDissolve,
    canRenew: active && room.renewState === 'pending' && onlineSet.has(me.openid),
    canExit: active && room.status !== ROOM_STATUS.DISSOLVING,
    canChargeRespond: active && playing,
    isOwner,
    onlineCount: onlineSet.size
  };
}

/** 最近计分单元（含批次） */
function latestUnitOf(records, batches) {
  return revokeCore.latestUnit(records, batches);
}

/** 摘要 ↔ 明细一致性（不一致返回 ERR_STATE_DRIFT，用于排障） */
function assertPendingConsistent(room) {
  const p = room.pending || {};
  if (p.charge && p.charge.count > 0 && (!p.charge.recordIds || p.charge.recordIds.length === 0)) {
    throw err('ERR_STATE_DRIFT', { field: 'pending.charge' });
  }
  if (p.revoke && !room.activeRevokeId) throw err('ERR_STATE_DRIFT', { field: 'pending.revoke' });
  if (p.settlement && !room.activeSettlementId) throw err('ERR_STATE_DRIFT', { field: 'pending.settlement' });
  if (p.dissolve && !room.activeDissolveId) throw err('ERR_STATE_DRIFT', { field: 'pending.dissolve' });
}

module.exports = {
  assert,
  assertRoom,
  assertActiveMember,
  pendingChargeCount,
  assertNoBlockingForRevoke,
  assertNoBlockingForSettle,
  assertNoBlockingForDissolve,
  isOnline,
  computePermissions,
  latestUnitOf,
  assertPendingConsistent
};
