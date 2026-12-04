/* AUTO-GENERATED from packages/cloud-lib/apply.js — DO NOT EDIT */
/* 两阶段应用：对账结果落地 / 撤回回退（开发文档 5.3.5、5.4.3、5.7）
 * 阶段 1 已落结果与游标；本模块按游标幂等推进，可被 job-timer 续跑。
 */
'use strict';

const C = require('../core/constants');
const { now: clockNow } = require('../core/time');
const { err } = require('./errors');
const { getDoc, withRoomTx, memberId } = require('./db');
const { deltaByOpenid } = require('../core/matching');
const { assertScoresZero } = require('./invariants');

const APPLY_CHUNK = C.APPLY_CHUNK;
const MAX_LOOPS = 500;

/** 对账结果应用 */
async function applyBatchResult(db, batchId) {
  for (let loop = 0; loop < MAX_LOOPS; loop++) {
    const batch = await getDoc(db, 'batches', batchId);
    if (!batch) throw err('ERR_STATE_DRIFT', { reason: 'batch_missing' });
    if (batch.appliedAt) return true;

    const cursor = batch.applyCursor;
    if (!cursor) throw err('ERR_STATE_DRIFT', { reason: 'batch_cursor_missing' });
    const dir = cursor.dir === 'balanced' ? 'balanced' : 'unbalanced';

    // (a) 记录终态
    if (cursor.recIdx < cursor.recordIds.length) {
      const slice = cursor.recordIds.slice(cursor.recIdx, cursor.recIdx + APPLY_CHUNK);
      const ts = clockNow();
      await db.runTransaction(async (tx) => {
        for (const rid of slice) {
          await tx.collection('records').doc(rid).update({
            data:
              dir === 'balanced'
                ? { status: C.RECORD_STATUS.EFFECTIVE, effectiveAt: ts }
                : { status: C.RECORD_STATUS.UNBALANCED_CANCELLED, cancelReason: C.CANCEL_REASON.UNBALANCED }
          });
        }
        await tx.collection('batches').doc(batchId).update({
          data: { 'applyCursor.recIdx': db.command.inc(slice.length) }
        });
      });
      continue;
    }

    // (b) 净分（仅账平）
    if (dir === 'balanced' && cursor.memIdx < cursor.memberOpenids.length) {
      const slice = cursor.memberOpenids.slice(cursor.memIdx, cursor.memIdx + APPLY_CHUNK);
      const deltas = deltaByOpenid(batch.entries || []);
      const ts = clockNow();
      await db.runTransaction(async (tx) => {
        for (const oid of slice) {
          const delta = deltas[oid] || 0;
          if (delta !== 0) {
            await tx.collection('room_members').doc(memberId(batch.roomId, oid)).update({
              data: { netScore: db.command.inc(delta), updatedAt: ts }
            });
          }
        }
        await tx.collection('batches').doc(batchId).update({
          data: { 'applyCursor.memIdx': db.command.inc(slice.length) }
        });
      });
      continue;
    }

    // (c) 收尾：批次定稿；只清理「本批」的 activeBatchId / pending.batch，避免摘掉新批次（审查报告 P0-4）
    await assertScoresZero(db, batch.roomId, 'batch_before_finalize');
    await withRoomTx(db, batch.roomId, async (tx, room) => {
      await tx.collection('batches').doc(batchId).update({
        data: {
          status: dir === 'balanced' ? C.BATCH_STATUS.BALANCED : C.BATCH_STATUS.CANCELLED,
          appliedAt: clockNow()
        }
      });
      const pendingBatchId = room.pending && room.pending.batch ? room.pending.batch.batchId : null;
      const patch = {};
      if (room.activeBatchId === batchId) patch.activeBatchId = null;
      if (pendingBatchId === batchId) {
        patch.pending = db.command.set(Object.assign({}, room.pending || {}, { batch: null }));
      }
      if (Object.keys(patch).length) {
        await tx.collection('rooms').doc(batch.roomId).update({ data: patch });
      }
    });
    return true;
  }
  throw err('ERR_INTERNAL', { reason: 'apply_loop_guard' });
}

/** 撤回回退应用（两阶段之二） */
async function applyRevokeResult(db, revokeId) {
  for (let loop = 0; loop < MAX_LOOPS; loop++) {
    const req = await getDoc(db, 'revoke_requests', revokeId);
    if (!req) throw err('ERR_STATE_DRIFT', { reason: 'revoke_missing' });
    if (req.appliedAt) return true;

    const cursor = req.applyCursor;
    if (!cursor) throw err('ERR_STATE_DRIFT', { reason: 'revoke_cursor_missing' });
    const recordIds = cursor.recordIds || [];
    const memberDeltas = cursor.memberDeltas || [];

    if (cursor.recIdx < recordIds.length) {
      const slice = recordIds.slice(cursor.recIdx, cursor.recIdx + APPLY_CHUNK);
      const ts = clockNow();
      await db.runTransaction(async (tx) => {
        for (const rid of slice) {
          await tx.collection('records').doc(rid).update({
            data: { status: C.RECORD_STATUS.REVOKED, revokedAt: ts, revokeRequestId: revokeId }
          });
        }
        await tx.collection('revoke_requests').doc(revokeId).update({
          data: { 'applyCursor.recIdx': db.command.inc(slice.length) }
        });
      });
      continue;
    }

    if (cursor.memIdx < memberDeltas.length) {
      const slice = memberDeltas.slice(cursor.memIdx, cursor.memIdx + APPLY_CHUNK);
      const ts = clockNow();
      await db.runTransaction(async (tx) => {
        for (const item of slice) {
          if (item.delta !== 0) {
            await tx.collection('room_members').doc(memberId(req.roomId, item.openid)).update({
              data: { netScore: db.command.inc(item.delta), updatedAt: ts }
            });
          }
        }
        await tx.collection('revoke_requests').doc(revokeId).update({
          data: { 'applyCursor.memIdx': db.command.inc(slice.length) }
        });
      });
      continue;
    }

    await assertScoresZero(db, req.roomId, 'revoke_before_finalize');
    await withRoomTx(db, req.roomId, async (tx, room) => {
      await tx.collection('revoke_requests').doc(revokeId).update({
        data: { status: 'passed', appliedAt: clockNow(), resolvedAt: req.resolvedAt || clockNow() }
      });
      const pendingRevokeId = room.pending && room.pending.revoke ? room.pending.revoke.requestId : null;
      const patch = {};
      if (room.activeRevokeId === revokeId) patch.activeRevokeId = null;
      if (pendingRevokeId === revokeId) {
        patch.pending = db.command.set(Object.assign({}, room.pending || {}, { revoke: null }));
      }
      if (Object.keys(patch).length) {
        await tx.collection('rooms').doc(req.roomId).update({ data: patch });
      }
    });
    return true;
  }
  throw err('ERR_INTERNAL', { reason: 'revoke_apply_loop_guard' });
}

/** 新增记账 → 取消待确认撤回（PRD 4.8.3） */
async function cancelPendingRevokeIfAny(tx, room, now) {
  const r = room.pending && room.pending.revoke;
  if (!r) return false;
  await tx.collection('revoke_requests').doc(r.requestId).update({
    data: {
      status: 'cancelled',
      resolveReason: 'new_record',
      resolvedAt: now
    }
  });
  const pending = Object.assign({}, room.pending, { revoke: null });
  await tx.collection('rooms').doc(room._id).update({
    data: { activeRevokeId: null, pending }
  });
  return true;
}

module.exports = { applyBatchResult, applyRevokeResult, cancelPendingRevokeIfAny };
