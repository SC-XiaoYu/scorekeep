/* 撤回域：发起 / 确认 / 取消（开发文档 4.10、5.4）
 * 「撤回待确认」不落库：记录保持 effective，由 rooms.pending.revoke 派生（D-22）
 */
'use strict';

const C = require('../core/constants');
const score = require('../core/score');
const revokeCore = require('../core/revoke');
const { err } = require('../lib/errors');
const { withRoomTx, getDoc, listRecords, listBatches, memberId, txMember, newId, withoutId } = require('../lib/db');
const { mergePending } = require('../lib/pending');
const { applyRevokeResult } = require('../lib/apply');
const guard = require('../lib/guard');

const { ROOM_STATUS, MEMBER_STATE, RECORD_STATUS, RECORD_TYPE, BATCH_STATUS } = C;

function unitLabelOf(unit) {
  if (!unit) return '';
  if (unit.type === 'batch') return `本次对账 · ${unit.recordIds.length} 笔`;
  const r = unit.records[0];
  const typeText = r.type === RECORD_TYPE.PAY ? '指定支付' : r.type === RECORD_TYPE.CHARGE ? '指定收取' : '不指定收付';
  return `${typeText} · ${r.amount} 分`;
}

function rollbackDeltas(unit) {
  const related = revokeCore.relatedPlayers(unit);
  const map = {};
  for (const oid of related) {
    let delta = 0;
    for (const r of unit.records) delta += score.rollbackDeltaOf(r, oid);
    map[oid] = delta;
  }
  return related.map((oid) => ({ openid: oid, delta: map[oid] || 0 }));
}

async function revokeRequest(ctx, payload) {
  const db = ctx.db;
  const now = ctx.now();
  const roomId = payload && payload.roomId;
  const targetType = payload && payload.targetType;
  const targetId = payload && payload.targetId;
  if (!roomId || (targetType !== 'record' && targetType !== 'batch') || !targetId) throw err('ERR_INVALID_PARAM');

  const room = await getDoc(db, 'rooms', roomId);
  guard.assertRoom(room, [ROOM_STATUS.PLAYING]);
  const me = await getDoc(db, 'room_members', memberId(roomId, ctx.openid));
  guard.assertActiveMember(me);
  guard.assertNoBlockingForRevoke(room);

  const records = await listRecords(db, roomId, 200);
  const batches = await listBatches(db, roomId, 100);
  const unit = revokeCore.latestUnit(records, batches);
  if (!unit) throw err('ERR_REVOKE_NOT_LATEST');
  if (!revokeCore.isTargetLatest(unit, targetType, targetId)) throw err('ERR_REVOKE_NOT_LATEST');

  // 相关玩家必须都在房间内（未离场）
  const members = (await db.collection('room_members').where({ roomId }).limit(100).get()).data || [];
  const memberMap = {};
  for (const m of members) memberMap[m.openid] = m;
  const related = revokeCore.relatedPlayers(unit);
  if (!related.every((oid) => memberMap[oid] && memberMap[oid].state === MEMBER_STATE.ACTIVE)) {
    throw err('ERR_REVOKE_TARGET_LEFT');
  }

  const requiredOpenids = related.filter((oid) => oid !== ctx.openid);
  const deltas = rollbackDeltas(unit);
  const revokeId = newId('rev');
  const autoPass = requiredOpenids.length === 0;
  const doc = {
    _id: revokeId,
    roomId,
    targetType: unit.type,
    targetIds: unit.recordIds.slice(),
    targetBatchId: unit.batchId,
    unitSeq: unit.unitSeq,
    initiatorOpenid: ctx.openid,
    requiredOpenids,
    approvedOpenids: [],
    rejectedOpenids: [],
    status: autoPass ? 'passed' : 'pending',
    resolveReason: autoPass ? 'all_approved' : null,
    createdAt: now,
    resolvedAt: autoPass ? now : null,
    applyCursor: {
      dir: 'rollback',
      recordIds: unit.recordIds.slice(),
      memberDeltas: deltas,
      recIdx: 0,
      memIdx: 0
    },
    appliedAt: null
  };

  await withRoomTx(db, roomId, async (tx, r) => {
    guard.assertNoBlockingForRevoke(r);
    const seqNow = r.seq || 0;
    if (seqNow !== (room.seq || 0)) throw err('ERR_REVOKE_NOT_LATEST');
    await tx.collection('revoke_requests').doc(revokeId).set({ data: withoutId(doc) });
    const patch = {};
    if (!autoPass) {
      patch.activeRevokeId = revokeId;
      patch.pending = db.command.set(
        mergePending(r.pending, {
          revoke: {
            requestId: revokeId,
            initiatorOpenid: ctx.openid,
            targetType: unit.type,
            targetIds: unit.recordIds.slice(),
            unitLabel: unitLabelOf(unit),
            requiredOpenids,
            approvedOpenids: [],
            createdAt: now
          }
        })
      );
    }
    if (Object.keys(patch).length) await tx.collection('rooms').doc(roomId).update({ data: patch });
  });

  if (autoPass) await applyRevokeResult(db, revokeId);
  return {
    data: { revokeId, requiredOpenids, unitLabel: unitLabelOf(unit), autoPassed: autoPass },
    rev: null
  };
}

async function revokeRespond(ctx, payload) {
  const db = ctx.db;
  const now = ctx.now();
  const roomId = payload && payload.roomId;
  const revokeId = payload && payload.revokeId;
  const accept = !!(payload && payload.accept);
  if (!roomId || !revokeId) throw err('ERR_INVALID_PARAM');

  let passed = false;
  await withRoomTx(db, roomId, async (tx, room) => {
    guard.assertRoom(room, [ROOM_STATUS.PLAYING]);
    let req;
    try {
      req = (await tx.collection('revoke_requests').doc(revokeId).get()).data;
    } catch (e) {
      throw err('ERR_INVALID_PARAM');
    }
    if (!req || req.status !== 'pending') throw err('ERR_INVALID_PARAM', { reason: 'revoke_not_pending' });
    // 请求必须属于当前房间，防止跨房清空本房 pending（审查报告 P0-3）
    if (req.roomId !== roomId) throw err('ERR_INVALID_PARAM', { reason: 'room_mismatch' });
    const me = await txMember(tx, roomId, ctx.openid);
    guard.assertActiveMember(me);
    if ((req.requiredOpenids || []).indexOf(ctx.openid) === -1) throw err('ERR_NOT_MEMBER');
    if ((req.approvedOpenids || []).indexOf(ctx.openid) >= 0) return;

    if (!accept) {
      await tx.collection('revoke_requests').doc(revokeId).update({
        data: {
          status: 'rejected',
          resolveReason: 'rejected',
          resolvedAt: now,
          rejectedOpenids: Array.from(new Set((req.rejectedOpenids || []).concat(ctx.openid)))
        }
      });
      await tx.collection('rooms').doc(roomId).update({
        data: {
          activeRevokeId: null,
          pending: db.command.set(mergePending(room.pending, { revoke: null }))
        }
      });
      return;
    }

    const approved = Array.from(new Set((req.approvedOpenids || []).concat(ctx.openid)));
    const all = (req.requiredOpenids || []).every((oid) => approved.indexOf(oid) >= 0);
    if (!all) {
      await tx.collection('revoke_requests').doc(revokeId).update({ data: { approvedOpenids: approved } });
      await tx.collection('rooms').doc(roomId).update({
        data: {
          pending: db.command.set(
            mergePending(room.pending, {
              revoke: Object.assign({}, room.pending.revoke, { approvedOpenids: approved })
            })
          )
        }
      });
      return;
    }

    passed = true;
    await tx.collection('revoke_requests').doc(revokeId).update({
      data: {
        status: 'passed',
        resolveReason: 'all_approved',
        resolvedAt: now,
        approvedOpenids: approved,
        applyCursor: req.applyCursor || {
          dir: 'rollback',
          recordIds: req.targetIds,
          memberDeltas: [],
          recIdx: 0,
          memIdx: 0
        }
      }
    });
    await tx.collection('rooms').doc(roomId).update({
      data: {
        activeRevokeId: null,
        pending: db.command.set(mergePending(room.pending, { revoke: null }))
      }
    });
  });

  if (passed) await applyRevokeResult(db, revokeId);
  return { data: { status: passed ? 'passed' : accept ? 'pending' : 'rejected' }, rev: null };
}

async function revokeCancel(ctx, payload) {
  const db = ctx.db;
  const now = ctx.now();
  const roomId = payload && payload.roomId;
  const revokeId = payload && payload.revokeId;
  if (!roomId || !revokeId) throw err('ERR_INVALID_PARAM');

  await withRoomTx(db, roomId, async (tx, room) => {
    let req = null;
    try {
      req = (await tx.collection('revoke_requests').doc(revokeId).get()).data;
    } catch (e) {
      throw err('ERR_INVALID_PARAM');
    }
    if (!req || req.roomId !== roomId) throw err('ERR_INVALID_PARAM');
    if (req.status !== 'pending') throw err('ERR_INVALID_PARAM');
    if (req.initiatorOpenid !== ctx.openid) throw err('ERR_NOT_MEMBER');
    await tx.collection('revoke_requests').doc(revokeId).update({
      data: { status: 'cancelled', resolveReason: 'initiator_cancel', resolvedAt: now }
    });
    await tx.collection('rooms').doc(roomId).update({
      data: {
        activeRevokeId: null,
        pending: db.command.set(mergePending(room.pending, { revoke: null }))
      }
    });
  });
  return { data: { status: 'cancelled' }, rev: null };
}

module.exports = {
  'revoke.request': revokeRequest,
  'revoke.respond': revokeRespond,
  'revoke.cancel': revokeCancel
};
