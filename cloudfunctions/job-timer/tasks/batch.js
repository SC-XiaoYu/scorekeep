/* 定时任务：批次超时对账 / 应用续跑（J-1、J-2） */
'use strict';

const C = require('../core/constants');
const { getDoc } = require('../lib/db');
const { applyBatchResult } = require('../lib/apply');
const { reconcileBatch } = require('../lib/reconcile');

async function run(ctx) {
  const db = ctx.db;
  const started = ctx.now();
  const out = { J1: 0, J2: 0 };

  // J-1 批次超时对账（30s 到点，2s 容差）
  const b = await db
    .collection('batches')
    .where({
      status: C.BATCH_STATUS.COLLECTING,
      deadlineAt: db.command.lt(started - C.BATCH_TIMER_GRACE_MS)
    })
    .limit(20)
    .get();
  for (const batch of (b && b.data) || []) {
    const room = await getDoc(db, 'rooms', batch.roomId);
    if (!room || room.isDeleted || room.status !== C.ROOM_STATUS.PLAYING) continue;
    try {
      await reconcileBatch(ctx, room, batch, 'timeout');
      out.J1 += 1;
    } catch (e) {
      if (!e || (e.code !== 'ERR_BATCH_STALE' && e.code !== 'ERR_ROOM_LOCKED')) {
        console.error('[J-1] reconcile failed', batch._id, e && e.message);
      }
    }
  }

  // J-2 应用续跑
  const r = await db
    .collection('batches')
    .where({ status: C.BATCH_STATUS.RECONCILING, appliedAt: null })
    .limit(20)
    .get();
  for (const batch of (r && r.data) || []) {
    try {
      await applyBatchResult(db, batch._id);
      out.J2 += 1;
    } catch (e) {
      console.error('[J-2] apply failed', batch._id, e && e.message);
    }
  }
  return out;
}

module.exports = { id: 'J-1', run };
