/* AUTO-GENERATED from packages/cloud-lib/presence.js — DO NOT EDIT */
/* 在线心跳（D-04：page='room' 且心跳 ≤ 90s） */
'use strict';

const { ONLINE_TTL_MS } = require('../core/constants');
const { now: clockNow } = require('../core/time');
const { memberId } = require('./db');

function presenceId(roomId, openid) {
  return `${roomId}_${openid}`;
}

/** upsert presence（事务外，天然幂等） */
async function touchPresence(db, roomId, openid, page, at) {
  const ts = at || clockNow();
  await db
    .collection('room_presence')
    .doc(presenceId(roomId, openid))
    .set({ data: { roomId, openid, page, at: ts, updatedAt: ts } });
  return ts;
}

/** 在线成员 openid 集合 */
async function onlineOpenids(db, roomId, at) {
  const ts = at || clockNow();
  const res = await db.collection('room_presence').where({ roomId }).limit(100).get();
  return new Set(
    ((res && res.data) || [])
      .filter((p) => p.page === 'room' && ts - (Number(p.at) || 0) <= ONLINE_TTL_MS)
      .map((p) => p.openid)
  );
}

/** 房间在线人数 */
async function onlineCount(db, roomId, at) {
  return (await onlineOpenids(db, roomId, at)).size;
}

module.exports = { presenceId, touchPresence, onlineOpenids, onlineCount, memberId };
