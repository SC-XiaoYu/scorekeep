/* 结算域：发起 / 同意拒绝 / 结果（开发文档 4.11、5.5） */
'use strict';

const C = require('../core/constants');
const money = require('../core/money');
const { err } = require('../lib/errors');
const { withRoomTx, getDoc, memberId, txMember, newId } = require('../lib/db');
const { mergePending } = require('../lib/pending');
const guard = require('../lib/guard');
const { completeSettlement, buildPlayers, buildResult, signShareToken } = require('../lib/snapshot');
const { ROOM_STATUS, MEMBER_STATE, SETTLE_MODE, RECORD_STATUS } = C;

async function activeMembersOf(db, roomId) {
  const res = await db.collection('room_members').where({ roomId }).limit(100).get();
  return ((res && res.data) || []).filter((m) => m.state === MEMBER_STATE.ACTIVE);
}

async function settleRequest(ctx, payload) {
  const db = ctx.db;
  const now = ctx.now();
  const roomId = payload && payload.roomId;
  if (!roomId) throw err('ERR_INVALID_PARAM');

  const room = await getDoc(db, 'rooms', roomId);
  if (!room) throw err('ERR_ROOM_NOT_FOUND');
  if (room.isDeleted) throw err('ERR_ROOM_DISBANDED');
  if (room.status === ROOM_STATUS.SETTLED) throw err('ERR_ALREADY_SETTLED');
  guard.assertRoom(room, [ROOM_STATUS.PLAYING]);
  const me = await getDoc(db, 'room_members', memberId(roomId, ctx.openid));
  guard.assertActiveMember(me);
  guard.assertNoBlockingForSettle(room, room.memberCount || 0);

  let mode = room.settleMode;
  const requestedMode = payload && payload.settleMode;
  if (requestedMode !== undefined) {
    if (requestedMode !== SETTLE_MODE.SCORE && requestedMode !== SETTLE_MODE.MONEY) {
      throw err('ERR_INVALID_PARAM', { reason: 'settleMode' });
    }
    mode = requestedMode;
  }
  let unitPriceCents = null;
  if (mode === SETTLE_MODE.MONEY) {
    const input = payload && payload.unitPriceCents;
    if (input !== undefined && input !== null) {
      if (!Number.isInteger(input) || input <= 0 || input > C.MAX_PRICE_CENTS) throw err('ERR_PRICE_FORMAT');
      unitPriceCents = input;
    } else if (room.unitPriceCents) {
      unitPriceCents = room.unitPriceCents;
    } else {
      throw err('ERR_PRICE_REQUIRED');
    }
  }

  const membersRes = await db.collection('room_members').where({ roomId }).limit(100).get();
  const members = (membersRes && membersRes.data) || [];
  const requiredOpenids = members
    .filter((m) => m.state === MEMBER_STATE.ACTIVE && m.openid !== ctx.openid)
    .map((m) => m.openid);
  const players = buildPlayers(members, mode, unitPriceCents);
  const preview = buildResult(players, mode, unitPriceCents);

  const settlementId = newId('st');
  const expiresAt = now + C.SETTLE_TIMEOUT_MS;

  await withRoomTx(db, roomId, async (tx, r) => {
    if (r.status !== ROOM_STATUS.PLAYING) throw err('ERR_ROOM_LOCKED');
    guard.assertNoBlockingForSettle(r, r.memberCount || 0);
    await tx.collection('settlements').doc(settlementId).set({
      data: {
        roomId,
        initiatorOpenid: ctx.openid,
        settleMode: mode,
        unitPriceCents,
        requiredOpenids,
        approvedOpenids: [],
        rejectedOpenids: [],
        status: 'pending',
        result: null,
        createdAt: now,
        resolvedAt: null,
        snapshotAt: null,
        expiresAt,
        forceDeleteAt: now + C.SETTLE_FORCE_DELETE_MS
      }
    });
    await tx.collection('rooms').doc(roomId).update({
      data: {
        status: ROOM_STATUS.SETTLING,
        settleMode: mode,
        unitPriceCents,
        activeSettlementId: settlementId,
        settleExpiresAt: expiresAt,
        forceDeleteAt: now + C.SETTLE_FORCE_DELETE_MS,
        pending: db.command.set(
          mergePending(r.pending, {
            settlement: {
              settlementId,
              initiatorOpenid: ctx.openid,
              requiredOpenids,
              approvedOpenids: [],
              unitPriceCents,
              createdAt: now,
              settleExpiresAt: expiresAt
            }
          })
        )
      }
    });
  });

  let result = null;
  // D-01：无人可确认 → 直接全票通过
  if (requiredOpenids.length === 0) {
    result = await completeSettlement(db, roomId, settlementId);
  }
  return {
    data: {
      settlementId,
      requiredOpenids,
      preview,
      settleMode: mode,
      unitPriceCents,
      autoPassed: requiredOpenids.length === 0,
      result
    },
    rev: null
  };
}

async function settleRespond(ctx, payload) {
  const db = ctx.db;
  const now = ctx.now();
  const roomId = payload && payload.roomId;
  const settlementId = payload && payload.settlementId;
  const accept = !!(payload && payload.accept);
  if (!roomId || !settlementId) throw err('ERR_INVALID_PARAM');

  let allApproved = false;
  await withRoomTx(db, roomId, async (tx, room) => {
    guard.assertRoom(room, [ROOM_STATUS.SETTLING]);
    let st;
    try {
      st = (await tx.collection('settlements').doc(settlementId).get()).data;
    } catch (e) {
      throw err('ERR_INVALID_PARAM');
    }
    if (!st || st.status !== 'pending') throw err('ERR_INVALID_PARAM', { reason: 'settle_not_pending' });
    // 结算请求必须属于当前房间，防止跨房回写状态（审查报告 P0-3）
    if (st.roomId !== roomId) throw err('ERR_INVALID_PARAM', { reason: 'room_mismatch' });
    const me = await txMember(tx, roomId, ctx.openid);
    guard.assertActiveMember(me);
    if ((st.requiredOpenids || []).indexOf(ctx.openid) === -1) throw err('ERR_NOT_MEMBER');

    if (!accept) {
      await tx.collection('settlements').doc(settlementId).update({
        data: {
          status: 'rejected',
          resolveReason: 'rejected',
          resolvedAt: now,
          rejectedOpenids: Array.from(new Set((st.rejectedOpenids || []).concat(ctx.openid)))
        }
      });
      await tx.collection('rooms').doc(roomId).update({
        data: {
          status: ROOM_STATUS.PLAYING,
          activeSettlementId: null,
          settleExpiresAt: null,
          forceDeleteAt: null,
          pending: db.command.set(mergePending(room.pending, { settlement: null }))
        }
      });
      return;
    }

    const approved = Array.from(new Set((st.approvedOpenids || []).concat(ctx.openid)));
    allApproved = (st.requiredOpenids || []).every((oid) => approved.indexOf(oid) >= 0);
    await tx.collection('settlements').doc(settlementId).update({ data: { approvedOpenids: approved } });
    await tx.collection('rooms').doc(roomId).update({
      data: {
        pending: db.command.set(
          mergePending(room.pending, {
            settlement: Object.assign({}, room.pending.settlement, { approvedOpenids: approved })
          })
        )
      }
    });
  });

  let result = null;
  if (allApproved) result = await completeSettlement(db, roomId, settlementId);
  return {
    data: { status: allApproved ? 'passed' : accept ? 'pending' : 'rejected', result },
    rev: null
  };
}

async function settleResult(ctx, payload) {
  const db = ctx.db;
  const roomId = payload && payload.roomId;
  if (!roomId) throw err('ERR_INVALID_PARAM');
  const room = await getDoc(db, 'rooms', roomId);
  if (!room) throw err('ERR_ROOM_NOT_FOUND');
  const me = await getDoc(db, 'room_members', memberId(roomId, ctx.openid));
  if (!me) throw err('ERR_NOT_MEMBER');
  if (room.status !== ROOM_STATUS.SETTLED) throw err('ERR_INVALID_PARAM', { reason: 'not_settled' });

  const res = await db
    .collection('settlements')
    .where({ roomId, status: 'passed' })
    .orderBy('createdAt', 'desc')
    .limit(1)
    .get();
  const st = (res && res.data && res.data[0]) || null;
  if (!st || !st.result) throw err('ERR_STATE_DRIFT', { reason: 'settlement_result_missing' });

  const players = (st.result.players || []).map((p) =>
    Object.assign({}, p, {
      isMvp: (st.result.mvpOpenids || []).indexOf(p.openid) >= 0,
      isMe: p.openid === ctx.openid
    })
  );
  const totals = st.result.totals || money.totalsOf(players, st.unitPriceCents);
  return {
    data: {
      roomCode: room.code,
      settledAt: room.settledAt || st.resolvedAt,
      settleMode: st.settleMode,
      unitPriceCents: st.unitPriceCents,
      players,
      totals,
      mvpOpenids: st.result.mvpOpenids || [],
      shareTokens: {
        named: signShareToken(st._id, false),
        anonymous: signShareToken(st._id, true)
      }
    },
    rev: room.rev
  };
}

module.exports = {
  'settle.request': settleRequest,
  'settle.respond': settleRespond,
  'settle.result': settleResult
};
