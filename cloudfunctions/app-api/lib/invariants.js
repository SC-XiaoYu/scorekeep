/* AUTO-GENERATED from packages/cloud-lib/invariants.js — DO NOT EDIT */
/* 不变量校验：生产路径实际调用的 Σ净分 / pending 检查（审查报告 P0-6）
 * 事务内不做全量成员读取（>30 ops），在收尾事务前读取并断言。
 */
'use strict';

const C = require('../core/constants');
const { err } = require('./errors');
const { sumScores, assertSumZero } = require('../core/score');

const PENDING_STATUSES = [C.RECORD_STATUS.PENDING_CONFIRM, C.RECORD_STATUS.PENDING_RECONCILE];

async function listMembers(db, roomId) {
  const res = await db.collection('room_members').where({ roomId }).limit(100).get();
  return (res && res.data) || [];
}

/** Σ净分必须为 0 */
async function assertScoresZero(db, roomId, stage) {
  const members = await listMembers(db, roomId);
  assertSumZero(members);
  return sumScores(members);
}

/** 不允许存在待确认收取 / 待对账记录（结算前、应用收尾前） */
async function assertNoPendingRecords(db, roomId, stage) {
  const res = await db
    .collection('records')
    .where({ roomId, status: db.command.in(PENDING_STATUSES) })
    .limit(1)
    .get();
  if (((res && res.data) || []).length) {
    throw err('ERR_STATE_DRIFT', { roomId, reason: 'pending_records', stage: stage || 'pending' });
  }
}

module.exports = { assertScoresZero, assertNoPendingRecords, listMembers };
