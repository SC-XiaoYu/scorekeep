/* 定时任务：结算 24h 超时 / 快照续跑 / 历史与日志清理 / 不变量巡检 */
'use strict';

const C = require('../core/constants');
const { getDoc, withRoomTx, fetchAll } = require('../lib/db');
const { completeSettlement } = require('../lib/snapshot');
const { sumScores } = require('../core/score');

async function run(ctx) {
  const db = ctx.db;
  const now = ctx.now();
  const out = { J5: 0, J11: 0, J11c: 0, J12: 0, J14: 0, J15: 0, J19: 0 };

  // J-5 结算 24h 超时：房间回 playing，保留 forceDeleteAt 供 72h 强删
  const expired = await db
    .collection('settlements')
    .where({ status: 'pending', expiresAt: db.command.lt(now) })
    .limit(20)
    .get();
  for (const st of (expired && expired.data) || []) {
    try {
      await withRoomTx(db, st.roomId, async (tx, room) => {
        await tx.collection('settlements').doc(st._id).update({
          data: { status: 'expired', resolvedAt: now }
        });
        if (room.activeSettlementId === st._id) {
          await tx.collection('rooms').doc(st.roomId).update({
            data: {
              status: C.ROOM_STATUS.PLAYING,
              activeSettlementId: null,
              pending: Object.assign({}, room.pending || {}, { settlement: null })
            }
          });
        }
      });
      out.J5 += 1;
    } catch (e) {
      console.error('[J-5] failed', st._id, e && e.message);
    }
  }

  // J-15 快照续跑：snapshotting 超过 60s
  const stuck = await db
    .collection('settlements')
    .where({ status: 'snapshotting', snapshotAt: db.command.lt(now - 60000) })
    .limit(10)
    .get();
  for (const st of (stuck && stuck.data) || []) {
    try {
      await completeSettlement(db, st.roomId, st._id);
      out.J15 += 1;
    } catch (e) {
      console.error('[J-15] failed', st._id, e && e.message);
    }
  }

  // J-19 结算定稿兜底：pending 但已全票（含 0 人确认）却未定稿
  const pendingAll = await db.collection('settlements').where({ status: 'pending' }).limit(20).get();
  for (const st of (pendingAll && pendingAll.data) || []) {
    try {
      const approved = st.approvedOpenids || [];
      const required = st.requiredOpenids || [];
      if (!required.every((oid) => approved.indexOf(oid) >= 0)) continue;
      if (st.expiresAt && st.expiresAt <= now) continue;
      const room = await getDoc(db, 'rooms', st.roomId);
      if (!room || room.isDeleted || room.status !== C.ROOM_STATUS.SETTLING) continue;
      if (room.activeSettlementId !== st._id) continue;
      await completeSettlement(db, st.roomId, st._id);
      out.J19 += 1;
    } catch (e) {
      console.error('[J-19] failed', st._id, e && e.message);
    }
  }

  // J-11 历史快照 7 天清理：先清分块（history_chunks），再清摘要文档
  const chunks = await db.collection('history_chunks').where({ expireAt: db.command.lt(now) }).limit(100).get();
  for (const c of (chunks && chunks.data) || []) {
    try {
      await db.collection('history_chunks').doc(c._id).remove();
      out.J11c += 1;
    } catch (e) {
      // ignore
    }
  }
  const snaps = await db.collection('history_snapshots').where({ expireAt: db.command.lt(now) }).limit(100).get();
  for (const s of (snaps && snaps.data) || []) {
    try {
      await db.collection('history_snapshots').doc(s._id).remove();
      out.J11 += 1;
    } catch (e) {
      // ignore
    }
  }

  // J-12 op_logs 7 天清理
  const logs = await db
    .collection('op_logs')
    .where({ createdAt: db.command.lt(now - C.OP_LOG_TTL_MS) })
    .limit(500)
    .get();
  for (const l of (logs && logs.data) || []) {
    try {
      await db.collection('op_logs').doc(l._id).remove();
      out.J12 += 1;
    } catch (e) {
      // ignore
    }
  }

  // J-14 不变量巡检（每 10 分钟抽样 20 个进行中房间；只告警不修复）
  const sample = Math.floor(now / 60000) % 10 !== 0
    ? { data: [] }
    : await db
    .collection('rooms')
    .where({ isDeleted: false, status: C.ROOM_STATUS.PLAYING })
    .limit(20)
    .get();
  for (const room of (sample && sample.data) || []) {
    try {
      const members = await fetchAll(() => db.collection('room_members').where({ roomId: room._id }), {
        pageSize: 50,
        maxPages: 2
      });
      const sum = sumScores(members);
      if (sum !== 0) {
        console.error('[INVARIANT_BROKEN]', { roomId: room._id, sum, action: 'J-14' });
        out.J14 += 1;
      }
      // activeCount 漂移告警（只告警不修复：不改字段、不写库）
      const actual = members.filter((m) => m.state === C.MEMBER_STATE.ACTIVE).length;
      if ((room.activeCount || 0) !== actual) {
        console.error('[STATE_DRIFT]', {
          roomId: room._id,
          field: 'activeCount',
          activeCount: room.activeCount,
          actual
        });
        out.J14 += 1;
      }
      if (room.pending && room.pending.revoke && !room.activeRevokeId) {
        console.error('[STATE_DRIFT]', { roomId: room._id, field: 'pending.revoke' });
      }
    } catch (e) {
      console.error('[J-14] failed', room._id, e && e.message);
    }
  }
  return out;
}

module.exports = { id: 'J-5', run };
