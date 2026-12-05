/* AUTO-GENERATED from packages/cloud-lib/lifecycle.js — DO NOT EDIT */
/* 房间生命周期收尾：解散 / 清空实时数据（action 与 job-timer 共用） */
'use strict';

const C = require('../core/constants');
const { withRoomTx } = require('./db');
const { emptyPending } = require('./pending');
const { releaseCode } = require('./code');

/** 物理清空房间实时子数据（幂等，可重跑） */
async function purgeRoomData(db, roomId) {
  // 刻意不包含 history_snapshots / history_chunks：已结算解散后历史明细仍须存活 7 天
  // （由 job-timer J-11 按 expireAt 清理；分块删除漏一半会让读端降级，故整轮只清实时数据）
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

/** 事务内放弃关闭的哨兵（抛出即整体回滚，零写入） */
function skipSignal(skipped) {
  const e = new Error(`closeRoom skipped: ${skipped}`);
  e.__closeRoomSkip = skipped;
  return e;
}

/**
 * requireEmpty 的事务外预检：普通集合查询（云开发事务内不支持 where 批量查询，官方限制）。
 * - 命中 active 成员 → notEmpty（调用方跳过关闭，零写入）
 * - 查询异常 → ok=false（调用方保守跳过关闭，交下一轮任务重试，避免误关不可逆）
 * - 通过 → 进事务后仅以事务内读到的 fresh.activeCount 复核
 */
async function precheckHasActiveMember(db, roomId) {
  try {
    const active = await db
      .collection('room_members')
      .where({ roomId, state: C.MEMBER_STATE.ACTIVE })
      .limit(1)
      .get();
    return { ok: true, notEmpty: !!(active && active.data && active.data.length) };
  } catch (e) {
    return { ok: false, error: e };
  }
}

/**
 * 关闭房间（tombstone 30 天）
 * @param {string} reason DISBAND_REASON
 * @param {object} [opts] { requireEmpty?: boolean } 默认 false，保持既有调用方行为不变。
 *   requireEmpty 为真的空房业务判定：
 *   1. 事务外预检（普通集合查询）：仍有 active 成员 → 返回 { skipped: 'not_empty' }，零写入；
 *      预检查询异常 → 保守跳过关闭并返回 { skipped: 'precheck_failed', error }（下一轮重试）。
 *   2. 预检通过后进事务，**事务内只以 fresh.activeCount 复核**（事务不支持 where）：
 *      activeCount > 0 则抛哨兵整体回滚并返回 { skipped: 'not_empty' }（不写 rooms、不
 *      releaseCode、不 purgeRoomData）。预检后并发 join 在事务内维护 activeCount，故被此步挡住。
 *   房间已在竞态中被关闭/删除时返回 { skipped: 'not_closable' }，不向调用方抛错。
 *   取舍：activeCount 向下漂移的极端场景不在 J-18 承诺内，由 J-14 [STATE_DRIFT] 告警兜底。
 */
async function closeRoom(db, room, reason, now, opts) {
  const o = opts || {};
  const ts = now || Date.now();
  if (o.requireEmpty) {
    const pre = await precheckHasActiveMember(db, room._id);
    if (!pre.ok) {
      // 预检查询失败时保守跳过：可逆（下一轮任务会重试），误关不可逆
      console.warn('[closeRoom] requireEmpty precheck failed, skip closing', room._id, pre.error && pre.error.message);
      return { skipped: 'precheck_failed', error: (pre.error && (pre.error.message || String(pre.error))) || 'precheck_failed' };
    }
    if (pre.notEmpty) return { skipped: 'not_empty' };
  }
  try {
    await withRoomTx(db, room._id, async (tx, fresh) => {
      if (o.requireEmpty && (fresh.activeCount || 0) > 0) {
        // 抛哨兵让整个事务回滚：连 withRoomTx 的 rev+1 也不会落库
        throw skipSignal('not_empty');
      }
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
  } catch (e) {
    if (e && e.__closeRoomSkip) return { skipped: e.__closeRoomSkip };
    // 仅在 requireEmpty 模式下把「已被他人关闭/删除」转为跳过，保持定时任务健壮；
    // 非 requireEmpty 路径必须原样抛错（room.exit / dissolve 依赖错误码）。
    if (o.requireEmpty && e && (e.code === 'ERR_ROOM_DISBANDED' || e.code === 'ERR_ROOM_NOT_FOUND')) {
      return { skipped: 'not_closable' };
    }
    throw e;
  }
  await releaseCode(db, room.code, ts);
  await purgeRoomData(db, room._id);
  return { disbandedAt: ts, reason };
}

module.exports = { purgeRoomData, closeRoom };
