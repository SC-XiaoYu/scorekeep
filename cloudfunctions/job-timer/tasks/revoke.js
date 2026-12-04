/* 定时任务：撤回超时 / 解散投票超时或掉线 / 会话与锁表清理 */
'use strict';

const C = require('../core/constants');
const { getDoc, withRoomTx } = require('../lib/db');
const { onlineOpenids } = require('../lib/presence');
const { applyRevokeResult } = require('../lib/apply');

async function run(ctx) {
  const db = ctx.db;
  const now = ctx.now();
  const out = { J3: 0, J4: 0, J16: 0, J17: 0 };

  // J-3 撤回 10 分钟超时
  const revokes = await db
    .collection('revoke_requests')
    .where({ status: 'pending', createdAt: db.command.lt(now - C.REVOKE_TIMEOUT_MS) })
    .limit(20)
    .get();
  for (const req of (revokes && revokes.data) || []) {
    try {
      await withRoomTx(db, req.roomId, async (tx, room) => {
        await tx.collection('revoke_requests').doc(req._id).update({
          data: { status: 'expired', resolveReason: 'timeout', resolvedAt: now }
        });
        if (room.pending && room.pending.revoke && room.pending.revoke.requestId === req._id) {
          await tx.collection('rooms').doc(req.roomId).update({
            data: { activeRevokeId: null, pending: Object.assign({}, room.pending, { revoke: null }) }
          });
        }
      });
      out.J3 += 1;
    } catch (e) {
      console.error('[J-3] failed', req._id, e && e.message);
    }
  }

  // J-16 撤回回退续跑
  const passed = await db
    .collection('revoke_requests')
    .where({ status: 'passed', appliedAt: null })
    .limit(20)
    .get();
  for (const req of (passed && passed.data) || []) {
    try {
      await applyRevokeResult(db, req._id);
      out.J16 += 1;
    } catch (e) {
      console.error('[J-16] failed', req._id, e && e.message);
    }
  }

  // J-4 解散投票：5 分钟超时，或任一投票人掉线（离线视为未同意）
  const dissolves = await db.collection('dissolves').where({ status: 'pending' }).limit(20).get();
  for (const d of (dissolves && dissolves.data) || []) {
    try {
      let failed = d.deadlineAt < now;
      if (!failed) {
        const online = await onlineOpenids(db, d.roomId, now);
        failed = (d.voters || []).some((oid) => !online.has(oid));
      }
      if (!failed) continue;
      await withRoomTx(db, d.roomId, async (tx, room) => {
        await tx.collection('dissolves').doc(d._id).update({
          data: { status: 'failed', resolvedAt: now, failCooldownUntil: now + C.DISSOLVE_COOLDOWN_MS }
        });
        await tx.collection('rooms').doc(d.roomId).update({
          data: {
            status: C.ROOM_STATUS.PLAYING,
            activeDissolveId: null,
            ownerDissolveCooldownUntil: now + C.DISSOLVE_COOLDOWN_MS,
            pending: Object.assign({}, room.pending || {}, { dissolve: null })
          }
        });
      });
      out.J4 += 1;
    } catch (e) {
      console.error('[J-4] failed', d._id, e && e.message);
    }
  }

  // J-17 jobs 清理
  const jobs = await db.collection('jobs').where({ expireAt: db.command.lt(now) }).limit(500).get();
  for (const j of (jobs && jobs.data) || []) {
    try {
      await db.collection('jobs').doc(j._id).remove();
      out.J17 += 1;
    } catch (e) {
      // ignore
    }
  }
  return out;
}

module.exports = { id: 'J-3', run };
