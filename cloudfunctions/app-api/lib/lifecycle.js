/* AUTO-GENERATED from packages/cloud-lib/lifecycle.js — DO NOT EDIT */
/* 房间生命周期收尾：解散 / 清空实时数据（action 与 job-timer 共用） */
'use strict';

const C = require('../core/constants');
const { withRoomTx } = require('./db');
const { emptyPending } = require('./pending');
const { releaseCode } = require('./code');

/** 物理清空房间实时子数据（幂等，可重跑） */
async function purgeRoomData(db, roomId) {
  const names = ['records', 'batches', 'revoke_requests', 'settlements', 'dissolves', 'room_presence', 'room_members'];
  for (const name of names) {
    // 单房记录软上限 5000 笔：分页删除，最多 60 轮（6000 条）兜底
    for (let round = 0; round < 60; round++) {
      let docs = [];
      try {
        const res = await db.collection(name).where({ roomId }).limit(100).get();
        docs = (res && res.data) || [];
      } catch (e) {
        docs = [];
      }
      if (!docs.length) break;
      for (const d of docs) {
        try {
          await db.collection(name).doc(d._id).remove();
        } catch (e) {
          // 忽略单条失败（下次任务幂等重试）
        }
      }
      if (docs.length < 100) break;
    }
  }
}

/**
 * 关闭房间（tombstone 30 天）
 * @param {string} reason DISBAND_REASON
 */
async function closeRoom(db, room, reason, now) {
  const ts = now || Date.now();
  await withRoomTx(db, room._id, async (tx) => {
    await tx.collection('rooms').doc(room._id).update({
      data: {
        status: C.ROOM_STATUS.CLOSED,
        isDeleted: true,
        disbandedAt: ts,
        disbandReason: reason,
        deletedAt: ts + C.TOMBSTONE_MS,
        activeBatchId: null,
        activeRevokeId: null,
        activeSettlementId: null,
        activeDissolveId: null,
        pending: db.command.set(emptyPending())
      }
    });
  });
  await releaseCode(db, room.code, ts);
  await purgeRoomData(db, room._id);
  return { disbandedAt: ts, reason };
}

module.exports = { purgeRoomData, closeRoom };
