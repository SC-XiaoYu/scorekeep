/* 定时任务：房间生命周期（24h/48h 回收、结算 72h 强删、tombstone 清理） */
'use strict';

const C = require('../core/constants');
const { getDoc } = require('../lib/db');
const { onlineOpenids } = require('../lib/presence');
const { closeRoom, purgeRoomData } = require('../lib/lifecycle');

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

  // J-7 / J-8 24h 到期：无在线 → 回收；有在线 → 发起续期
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
      const online = await onlineOpenids(db, room._id, now);
      if (!online.size) {
        await closeRoom(db, room, C.DISBAND_REASON.AUTO_NO_ONLINE, now);
        out.J7 += 1;
        continue;
      }
      const required = Array.from(online);
      await db.collection('rooms').doc(room._id).update({
        data: {
          renewState: 'pending',
          pending: db.command.set(
            Object.assign({}, room.pending || {}, {
              renew: {
                deadlineAt: now + C.RENEW_WINDOW_MS,
                requiredOpenids: required,
                approvedOpenids: []
              }
            })
          )
        }
      });
      out.J8 += 1;
    } catch (e) {
      console.error('[J-7/8] failed', room._id, e && e.message);
    }
  }

  // J-9 续期确认超时 → failed（之后只走 48h 强删）
  const renewing = await db.collection('rooms').where({ renewState: 'pending', isDeleted: false }).limit(20).get();
  for (const room of (renewing && renewing.data) || []) {
    try {
      const renew = room.pending && room.pending.renew;
      if (!renew || renew.deadlineAt >= now) continue;
      await db.collection('rooms').doc(room._id).update({
        data: { renewState: 'failed', pending: Object.assign({}, room.pending, { renew: null }) }
      });
      out.J9 += 1;
    } catch (e) {
      console.error('[J-9] failed', room._id, e && e.message);
    }
  }

  // J-10 48h 未续期强制解散
  const hard = await db
    .collection('rooms')
    .where({
      isDeleted: false,
      status: C.ROOM_STATUS.PLAYING,
      renewState: db.command.neq('passed'),
      hardExpiresAt: db.command.lt(now)
    })
    .limit(20)
    .get();
  for (const room of (hard && hard.data) || []) {
    try {
      await closeRoom(db, room, C.DISBAND_REASON.FORCE_48H, now);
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
