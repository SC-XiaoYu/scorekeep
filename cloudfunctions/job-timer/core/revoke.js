/* AUTO-GENERATED from packages/core/src/revoke.js — DO NOT EDIT */
/* 「最近一笔已生效计分」判定与撤回相关人（PRD 4.8 / 开发文档 5.2、5.4.2）
 * 纯函数，双端可用；L1-18/L1-19 覆盖。
 */
'use strict';

const C = require('./constants');

const { RECORD_STATUS, RECORD_TYPE, BATCH_STATUS } = C;

function sortByEffectiveDesc(a, b) {
  const at = Number(a.effectiveAt) || 0;
  const bt = Number(b.effectiveAt) || 0;
  if (bt !== at) return bt - at;
  return (Number(b.seq) || 0) - (Number(a.seq) || 0);
}

/**
 * 计算最近计分单元
 * @param {Array} records 房间全部记录
 * @param {Array|Object} batches 批次列表（或 id→batch 映射），用于判定批次归属
 * @returns {{type:'record'|'batch', recordIds:string[], records:Array, batchId:string|null, unitSeq:number}|null}
 */
function latestUnit(records, batches) {
  const effective = (records || []).filter((r) => r.status === RECORD_STATUS.EFFECTIVE);
  if (!effective.length) return null;
  const sorted = effective.slice().sort(sortByEffectiveDesc);
  const latest = sorted[0];
  const batchMap = indexBatches(batches);
  const batch = latest.batchId ? batchMap[latest.batchId] : null;

  if (latest.type === RECORD_TYPE.UNSPECIFIED && latest.batchId && batch && batch.status === BATCH_STATUS.BALANCED) {
    const unitRecords = effective
      .filter((r) => r.batchId === latest.batchId)
      .sort((a, b) => (Number(a.seq) || 0) - (Number(b.seq) || 0));
    return {
      type: 'batch',
      recordIds: unitRecords.map((r) => r._id),
      records: unitRecords,
      batchId: latest.batchId,
      unitSeq: unitRecords.reduce((m, r) => Math.max(m, Number(r.seq) || 0), 0)
    };
  }

  return {
    type: 'record',
    recordIds: [latest._id],
    records: [latest],
    batchId: null,
    unitSeq: Number(latest.seq) || 0
  };
}

function indexBatches(batches) {
  if (!batches) return Object.create(null);
  if (Array.isArray(batches)) {
    const map = Object.create(null);
    for (const b of batches) if (b) map[b._id] = b;
    return map;
  }
  return batches;
}

/**
 * 撤回相关玩家（确认范围）
 * 单笔：付款方 + 收款方；整批：有金额的参与者（无输赢不算）
 */
function relatedPlayers(unit) {
  if (!unit) return [];
  const set = new Set();
  for (const r of unit.records || []) {
    if (r.type === RECORD_TYPE.PAY || r.type === RECORD_TYPE.CHARGE) {
      if (r.fromOpenid) set.add(r.fromOpenid);
      if (r.toOpenid) set.add(r.toOpenid);
    } else if (r.type === RECORD_TYPE.UNSPECIFIED) {
      if (r.creatorOpenid) set.add(r.creatorOpenid);
    }
  }
  return Array.from(set);
}

/**
 * 目标是否等于最新单元
 * @param {object} unit
 * @param {'record'|'batch'} targetType
 * @param {string} targetId recordId 或 batchId
 */
function isTargetLatest(unit, targetType, targetId) {
  if (!unit) return false;
  if (targetType === 'batch') return unit.type === 'batch' && unit.batchId === targetId;
  return unit.type === 'record' && unit.recordIds.length === 1 && unit.recordIds[0] === targetId;
}

module.exports = { latestUnit, relatedPlayers, isTargetLatest };
