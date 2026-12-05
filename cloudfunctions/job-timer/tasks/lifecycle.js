/* 定时任务：房间生命周期（24h 到期续期 / 硬到期 1h 后强制解散、结算 72h 强删、tombstone 清理）
 * 新规则（2026-12 裁决）：
 *   - 有效期 24h；每次续期全票通过后 expiresAt = 续期时刻 + 24h，可反复续期；
 *   - hardExpiresAt = expiresAt + 1h，越过即强制解散（force_expired）；
 *   - 取消「24h 到期且无人在线 → 立即解散」，也取消原 48h 强制解散；
 *     无人在线到期不再立即解散，交由 J-10 在 hardExpiresAt 强解。
 */
'use strict';

const C = require('../core/constants');
const { withRoomTx } = require('../lib/db');
const { onlineOpenids } = require('../lib/presence');
const { closeRoom, purgeRoomData } = require('../lib/lifecycle');

/** 房间已在扫描与写回之间被关闭/物理删除：定时任务静默跳过（幂等，不视为失败） */
function isGone(e) {
  return !!(e && (e.code === 'ERR_ROOM_DISBANDED' || e.code === 'ERR_ROOM_NOT_FOUND'));
}

async function run(ctx) {
  const db = ctx.db;
  const now = ctx.now();
  const out = { J6: 0, J7: 0, J8: 0, J9: 0, J10: 0, J13: 0, J18: 0 };

  // J-6 结算 72h 强制删除（playing / settling 且 forceDeleteAt 到点）
  const force = await db
    .collection('rooms')
    .where({
      isDeleted: false,
      status: db.command.in([C.ROOM_STATUS.PLAYING, C.ROOM_STATUS.SETTLING]),
      forceDeleteAt: db.command.lt(now)
    })
    .limit(20)
    .get();
  for (const room of (force && force.data) || []) {
    try {
      if (!room.forceDeleteAt || room.forceDeleteAt >= now) continue;
      await closeRoom(db, room, C.DISBAND_REASON.SETTLE_TIMEOUT_72H, now);
      out.J6 += 1;
    } catch (e) {
      console.error('[J-6] failed', room._id, e && e.message);
    }
  }

  // J-7 / J-8 24h 到期：有在线 → 发起续期（30 分钟窗口）；无在线 → 不再立即解散，
  // 保留 renewState='none' 交 J-10 在 hardExpiresAt 强解（宽限期内有人上线仍可发起续期）。
  // out.J7 = 本轮「到期且无在线、等待硬到期」的扫描计数；out.J8 = 本轮新发起续期的房间数。
  const due = await db
    .collection('rooms')
    .where({
      isDeleted: false,
      status: C.ROOM_STATUS.PLAYING,
      renewState: 'none',
      expiresAt: db.command.lt(now)
    })
    .limit(20)
    .get();
  for (const room of (due && due.data) || []) {
    try {
      // 已越过硬到期：不再发起续期（必然失败），留给本轮 J-10 强解
      if (room.hardExpiresAt && room.hardExpiresAt <= now) continue;
      const online = await onlineOpenids(db, room._id, now);
      if (!online.size) {
        out.J7 += 1; // 新规则：不立即解散，等 hardExpiresAt 由 J-10 强解
        continue;
      }
      let started = false;
      // J-8 走 withRoomTx：条件更新（防止扫描后房间被关闭/状态变化时把 pending 写回），
      // 并统一 rev+1 / lastActivityAt（与 lib/db 事务约定一致）。
      await withRoomTx(
        db,
        room._id,
        async (tx, fresh) => {
          if (fresh.status !== C.ROOM_STATUS.PLAYING) return;
          if (fresh.renewState !== 'none') return;
          if (!fresh.expiresAt || fresh.expiresAt > now) return;
          if (fresh.hardExpiresAt && fresh.hardExpiresAt <= now) return;
          const required = Array.from(online);
          await tx.collection('rooms').doc(room._id).update({
            data: {
              renewState: 'pending',
              // 发起续期时同步维护硬到期 = expiresAt + 1h（旧数据 hardExpiresAt 可能还是 +24h，一并收敛）
              hardExpiresAt: fresh.expiresAt + C.HARD_EXPIRE_GRACE_MS,
              pending: db.command.set(
                Object.assign({}, fresh.pending || {}, {
                  renew: {
                    deadlineAt: now + C.RENEW_WINDOW_MS,
                    requiredOpenids: required,
                    approvedOpenids: []
                  }
                })
              )
            }
          });
          started = true;
        },
        { now: ctx.now }
      );
      if (started) out.J8 += 1;
    } catch (e) {
      if (isGone(e)) continue;
      console.error('[J-7/8] failed', room._id, e && e.message);
    }
  }

  // J-9 续期确认超时 → failed（之后到 hardExpiresAt 由 J-10 强解）
  const renewing = await db.collection('rooms').where({ renewState: 'pending', isDeleted: false }).limit(20).get();
  for (const room of (renewing && renewing.data) || []) {
    try {
      const renew = room.pending && room.pending.renew;
      if (!renew || renew.deadlineAt >= now) continue;
      let failed = false;
      // 条件更新：事务内复核房间仍 open/playing 且续期仍 pending，避免把陈旧 pending 写回已关闭房间
      await withRoomTx(
        db,
        room._id,
        async (tx, fresh) => {
          if (fresh.status !== C.ROOM_STATUS.PLAYING) return;
          if (fresh.renewState !== 'pending') return;
          const freshRenew = fresh.pending && fresh.pending.renew;
          if (!freshRenew || freshRenew.deadlineAt >= now) return;
          await tx.collection('rooms').doc(room._id).update({
            data: {
              renewState: 'failed',
              pending: db.command.set(Object.assign({}, fresh.pending, { renew: null }))
            }
          });
          failed = true;
        },
        { now: ctx.now }
      );
      if (failed) out.J9 += 1;
    } catch (e) {
      if (isGone(e)) continue;
      console.error('[J-9] failed', room._id, e && e.message);
    }
  }

  // J-10 硬到期强制解散（hardExpiresAt = expiresAt + 1h；不再有 48h 口径，
  // 也不再排除 renewState='passed'/其它续期状态——除已解散/已结算等终态外一律到期强解）
  const hard = await db
    .collection('rooms')
    .where({
      isDeleted: false,
      status: C.ROOM_STATUS.PLAYING,
      hardExpiresAt: db.command.lt(now)
    })
    .limit(20)
    .get();
  for (const room of (hard && hard.data) || []) {
    try {
      await closeRoom(db, room, C.DISBAND_REASON.FORCE_EXPIRED, now);
      out.J10 += 1;
    } catch (e) {
      console.error('[J-10] failed', room._id, e && e.message);
    }
  }

  // J-18 空房兜底：退出异常未关闭的房间，补做 all_left
  const empty = await db
    .collection('rooms')
    .where({
      isDeleted: false,
      status: C.ROOM_STATUS.PLAYING,
      activeCount: 0
    })
    .limit(20)
    .get();
  for (const room of (empty && empty.data) || []) {
    try {
      // 空房校验在 closeRoom 内完成（requireEmpty）：事务外预检 active 成员 + 事务内复核 activeCount，
      // 避免「事务外检查、另一事务关闭」的并发窗口；扫描后若有 room.join 成功，预检或事务内复核会
      // 判定非空并跳过（返回 skipped），不会误关。
      const res = await closeRoom(db, room, C.DISBAND_REASON.ALL_LEFT, now, { requireEmpty: true });
      if (res && res.skipped) continue;
      out.J18 += 1;
    } catch (e) {
      console.error('[J-18] failed', room._id, e && e.message);
    }
  }
  // J-13 tombstone 物理删除（30 天后）
  const tombs = await db
    .collection('rooms')
    .where({ isDeleted: true, deletedAt: db.command.lt(now) })
    .limit(20)
    .get();
  for (const room of (tombs && tombs.data) || []) {
    try {
      await purgeRoomData(db, room._id);
      await db.collection('rooms').doc(room._id).remove();
      out.J13 += 1;
    } catch (e) {
      console.error('[J-13] failed', room._id, e && e.message);
    }
  }
  return out;
}

module.exports = { id: 'J-6', run };
