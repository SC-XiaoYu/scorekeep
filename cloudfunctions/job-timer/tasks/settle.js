/* 定时任务：结算 24h 超时 / 快照续跑 / 历史与日志清理 / 不变量巡检 */
'use strict';

const C = require('../core/constants');
const { getDoc, withRoomTx, fetchAll } = require('../lib/db');
const { completeSettlement } = require('../lib/snapshot');
const { sumScores } = require('../core/score');

// 硬到期后再过 2h 仍 playing → 判定「卡住」（J-10 本应已强解）；仅告警，不加急强拆
const STUCK_PLAYING_MS = 2 * 3600000;

/** 房间已在扫描与写回之间被关闭/物理删除：静默跳过（幂等，不视为失败；与 lifecycle 一致） */
function isGone(e) {
  return !!(e && (e.code === 'ERR_ROOM_DISBANDED' || e.code === 'ERR_ROOM_NOT_FOUND'));
}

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
  // 注：以下抽样段只做 Σ净分 / activeCount / pending.revoke 校验；
  //     续期字段兜底巡检走下方「按 expiresAt 单独扫描」的独立批次，不受该抽样门限与 limit(20) 限制。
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

  // ── J-14 扩展：续期字段兜底巡检（T55）
  // 上面抽样段「每 10 分钟 + limit(20)」会漏掉存量房间；这里每轮独立扫描，不共用抽样门限，共两条：
  //   a) 按 expiresAt 扫「已过期仍 playing」（limit 50）：缺 hardExpiresAt 回填 + renewState 残留告警；
  //   b) 按 hardExpiresAt 扫「硬到期超 2h 仍 playing」（limit 20）：卡住告警（不受 a 的分页限制）。
  // 成本：每轮 2 次 rooms 范围查询（≤50 / ≤20 条，均不读子集合），仅命中漂移的房间各开 1 次回填事务。
  const expiredPlaying = await db
    .collection('rooms')
    .where({
      isDeleted: false,
      status: C.ROOM_STATUS.PLAYING,
      expiresAt: db.command.lt(now)
    })
    .limit(50)
    .get();
  for (const room of (expiredPlaying && expiredPlaying.data) || []) {
    try {
      // ① 缺 hardExpiresAt 且已过期 → 回填 hardExpiresAt = expiresAt + HARD_EXPIRE_GRACE_MS。
      //    回填是幂等且与新规则一致的操作：下一轮 J-10 即可按 hardExpiresAt 正常收起，
      //    真正消掉「缺字段 → 永不 force_expired」的永久存活；事务内复核，避免覆盖并发写入。
      if (!room.hardExpiresAt && room.expiresAt && room.expiresAt < now) {
        let backfilled = null;
        try {
          backfilled = await withRoomTx(
            db,
            room._id,
            async (tx, fresh) => {
              // 条件复核：房间仍 playing、仍缺字段、仍已过期才写；否则幂等跳过（不写库）
              if (fresh.status !== C.ROOM_STATUS.PLAYING) return null;
              if (fresh.hardExpiresAt) return null;
              if (!fresh.expiresAt || fresh.expiresAt >= now) return null;
              const hardExpiresAt = fresh.expiresAt + C.HARD_EXPIRE_GRACE_MS;
              await tx.collection('rooms').doc(room._id).update({ data: { hardExpiresAt } });
              return hardExpiresAt;
            },
            { now: ctx.now }
          );
        } catch (e) {
          if (!isGone(e)) console.error('[J-14] backfill hardExpiresAt failed', room._id, e && e.message);
        }
        console.error('[STATE_DRIFT]', {
          roomId: room._id,
          field: 'hardExpiresAt',
          expiresAt: room.expiresAt,
          reason: 'missing',
          backfilled
        });
        out.J14 += 1;
      }

      // ③ renewState='passed' 但 expiresAt 已过（F1 前的旧逻辑残留）→ 只告警，不修改：
      //    J-10 会按 hardExpiresAt 收起；F1 修复后新数据通过即复位 'none'，不会再有该态。
      if (room.renewState === 'passed' && room.expiresAt && room.expiresAt < now) {
        console.error('[STATE_DRIFT]', {
          roomId: room._id,
          field: 'renewState',
          reason: 'passed_but_expired'
        });
        out.J14 += 1;
      }
    } catch (e) {
      console.error('[J-14] expired scan failed', room._id, e && e.message);
    }
  }

  // ② 两字段都已过期却仍 playing 超过阈值（hardExpiresAt + 2h < now）→ 只告警计数，
  //    不在此处强拆（强拆口径统一归 J-10，避免两处关闭路径口径漂移）。
  //    单独用一小批扫描（limit 20）而不是复用上面的 limit(50) 分页：即使过期房间积压超过 50，
  //    也不会因为分页而长期漏报「卡住」这类最严重的信号；条件已带范围，命中数极少。
  const stuckPlaying = await db
    .collection('rooms')
    .where({
      isDeleted: false,
      status: C.ROOM_STATUS.PLAYING,
      hardExpiresAt: db.command.lt(now - STUCK_PLAYING_MS)
    })
    .limit(20)
    .get();
  for (const room of (stuckPlaying && stuckPlaying.data) || []) {
    console.error('[STATE_DRIFT]', {
      roomId: room._id,
      field: 'hardExpiresAt',
      overdue: now - room.hardExpiresAt,
      reason: 'stuck_playing'
    });
    out.J14 += 1;
  }
  return out;
}

module.exports = { id: 'J-5', run };
