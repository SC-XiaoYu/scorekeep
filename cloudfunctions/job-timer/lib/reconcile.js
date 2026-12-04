/* AUTO-GENERATED from packages/cloud-lib/reconcile.js — DO NOT EDIT */
/* 对账关批（可被 action / heartbeat / job-timer 复用）：阶段1落结果，阶段2两阶段应用 */
'use strict';

const C = require('../core/constants');
const matching = require('../core/matching');
const { err } = require('./errors');
const { withRoomTx, isDocNotFound, getDoc } = require('./db');
const { mergePending } = require('./pending');
const { applyBatchResult } = require('./apply');
const { onlineOpenids } = require('./presence');

const { BATCH_STATUS, ROOM_STATUS } = C;

/** 自动对账门槛（PRD 4.7.3） */
function shouldAutoReconcile(batch, onlineOpenids) {
  const submitters = new Set((batch.entries || []).map((e) => e.openid));
  if (submitters.size < C.BATCH_MIN_SUBMITTERS) return false;
  const responded = new Set([...(batch.noWinOpenids || []), ...submitters]);
  if (!onlineOpenids || !onlineOpenids.size) return false;
  return Array.from(onlineOpenids).every((oid) => responded.has(oid));
}

/**
 * @param {object} ctx {db, now}
 * @param {object} roomInput 已读房间
 * @param {object} batchInput 已读批次
 * @param {'manual'|'timeout'|'all_responded'} trigger
 */
async function reconcileBatch(ctx, roomInput, batchInput, trigger) {
  const db = ctx.db;
  const now = ctx.now();
  const roomId = roomInput._id;
  const batchId = batchInput._id;

  const plan = await withRoomTx(db, roomId, async (tx, room) => {
    if (room.status !== ROOM_STATUS.PLAYING) throw err('ERR_ROOM_LOCKED');
    let batch;
    try {
      batch = (await tx.collection('batches').doc(batchId).get()).data;
    } catch (e) {
      if (isDocNotFound(e)) return { stale: true };
      throw e;
    }
    if (!batch || batch.status !== BATCH_STATUS.COLLECTING) return { stale: true };

    const entries = (batch.entries || []).slice().sort((a, b) => (a.seq || 0) - (b.seq || 0));
    const totals = matching.batchTotals(entries);

    // 空批：直接关闭，不产生记录、不通知（PRD 4.7.4）
    if (entries.length === 0) {
      await tx.collection('batches').doc(batchId).update({
        data: {
          status: BATCH_STATUS.CANCELLED,
          closeTrigger: 'empty',
          closedAt: now,
          appliedAt: now,
          creditTotal: 0,
          debitTotal: 0,
          diff: 0
        }
      });
      await tx.collection('rooms').doc(roomId).update({
        data: { activeBatchId: null, pending: db.command.set(mergePending(room.pending, { batch: null })) }
      });
      return { result: 'empty' };
    }

    if (trigger === 'manual' && !entries.some((e) => e.openid !== batch.initiatorOpenid)) {
      throw err('ERR_BATCH_NEED_OTHER_INPUT');
    }
    const balanced = totals.creditTotal === totals.debitTotal;
    const recordIds = entries.map((e) => e.recordId);
    const memberOpenids = balanced ? Array.from(new Set(entries.map((e) => e.openid))) : [];

    await tx.collection('batches').doc(batchId).update({
      data: {
        status: BATCH_STATUS.RECONCILING,
        closedAt: now,
        closeTrigger: trigger,
        creditTotal: totals.creditTotal,
        debitTotal: totals.debitTotal,
        diff: totals.diff,
        matchings: balanced ? matching.greedyMatch(entries) : [],
        applyCursor: db.command.set({
          dir: balanced ? 'balanced' : 'unbalanced',
          recordIds,
          memberOpenids,
          recIdx: 0,
          memIdx: 0
        })
      }
    });
    await tx.collection('rooms').doc(roomId).update({
      data: {
        pending: db.command.set(mergePending(room.pending, { batch: { batchId, status: BATCH_STATUS.RECONCILING } }))
      }
    });
    return {
      result: balanced ? 'balanced' : 'unbalanced',
      creditTotal: totals.creditTotal,
      debitTotal: totals.debitTotal,
      diff: totals.diff
    };
  });

  if (plan.stale) return { result: 'already_closed', applied: true };
  if (plan.result !== 'empty') await applyBatchResult(db, batchId);
  return Object.assign({ applied: true }, plan);
}

/**
 * 提交/无输赢/撤回输入/心跳/离场后：若满足「所有在线玩家已响应 + ≥2 人提交金额」则立即对账
 * @returns {Promise<boolean>} 是否触发了对账
 */
async function autoReconcileIfReady(ctx, roomId) {
  const db = ctx.db;
  const room = await getDoc(db, 'rooms', roomId);
  if (!room || room.isDeleted || room.status !== ROOM_STATUS.PLAYING || !room.activeBatchId) return false;
  const batch = await getDoc(db, 'batches', room.activeBatchId);
  if (!batch || batch.status !== BATCH_STATUS.COLLECTING) return false;
  const online = await onlineOpenids(db, roomId, ctx.now());
  if (!shouldAutoReconcile(batch, online)) return false;
  try {
    await reconcileBatch(ctx, room, batch, 'all_responded');
    return true;
  } catch (e) {
    if (e && (e.code === 'ERR_BATCH_STALE' || e.code === 'ERR_ROOM_LOCKED')) return false;
    throw e;
  }
}

module.exports = { reconcileBatch, shouldAutoReconcile, autoReconcileIfReady };
