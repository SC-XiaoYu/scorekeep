/* AUTO-GENERATED from packages/core/src/score.js — DO NOT EDIT */
/* 净分推导与 Σ=0 不变量（PRD 2.3 / 开发文档 5.1） */
'use strict';

const { RECORD_TYPE, RECORD_STATUS, DIRECTION } = require('./constants');

/** 单条已生效记录对某玩家的净分增量（未生效返回 0） */
function deltaOf(record, openid) {
  if (!record || record.status !== RECORD_STATUS.EFFECTIVE) return 0;
  const amount = Number(record.amount) || 0;
  switch (record.type) {
    case RECORD_TYPE.PAY:
      if (record.fromOpenid === openid) return -amount;
      if (record.toOpenid === openid) return amount;
      return 0;
    case RECORD_TYPE.CHARGE:
      if (record.toOpenid === openid) return amount;
      if (record.fromOpenid === openid) return -amount;
      return 0;
    case RECORD_TYPE.UNSPECIFIED:
      if (record.creatorOpenid !== openid) return 0;
      return record.direction === DIRECTION.CREDIT ? amount : -amount;
    default:
      return 0;
  }
}

/** 撤回时反向回退量（-delta） */
function rollbackDeltaOf(record, openid) {
  return -deltaOf(record, openid);
}

/** 由记录集合推导每人净分 */
function netScores(records) {
  const out = Object.create(null);
  for (const r of records || []) {
    if (r.status !== RECORD_STATUS.EFFECTIVE) continue;
    addRecordToScores(out, r, 1);
  }
  return out;
}

/** 把一条记录按方向累加进 map（sign=1 生效 / -1 回退） */
function addRecordToScores(map, record, sign) {
  const amount = Number(record.amount) || 0;
  const bump = (openid, v) => {
    if (!openid) return;
    map[openid] = (map[openid] || 0) + v;
  };
  switch (record.type) {
    case RECORD_TYPE.PAY:
      bump(record.fromOpenid, -amount * sign);
      bump(record.toOpenid, amount * sign);
      break;
    case RECORD_TYPE.CHARGE:
      bump(record.toOpenid, amount * sign);
      bump(record.fromOpenid, -amount * sign);
      break;
    case RECORD_TYPE.UNSPECIFIED:
      bump(record.creatorOpenid, (record.direction === DIRECTION.CREDIT ? amount : -amount) * sign);
      break;
    default:
      break;
  }
  return map;
}

/** Σ净分（成员缓存版本） */
function sumScores(members) {
  return (members || []).reduce((s, m) => s + (Number(m.netScore) || 0), 0);
}

/** Σ净分（记录推导版本） */
function sumMap(map) {
  return Object.keys(map || {}).reduce((s, k) => s + map[k], 0);
}

class InvariantError extends Error {
  constructor(detail) {
    super('ERR_INVARIANT_BROKEN');
    this.code = 'ERR_INVARIANT_BROKEN';
    this.detail = detail;
  }
}

/** 断言 Σ=0，失败抛 InvariantError（事务回滚 + 告警） */
function assertSumZero(members) {
  const sum = sumScores(members);
  if (sum !== 0) throw new InvariantError({ sum });
  return true;
}

/** 结算前不变量：无 pending 记录 + 无待确认（PRD 7.10-5） */
function hasPendingRecords(records) {
  return (records || []).some(
    (r) => r.status === RECORD_STATUS.PENDING_CONFIRM || r.status === RECORD_STATUS.PENDING_RECONCILE
  );
}

module.exports = {
  deltaOf,
  rollbackDeltaOf,
  netScores,
  addRecordToScores,
  sumScores,
  sumMap,
  assertSumZero,
  hasPendingRecords,
  InvariantError
};
