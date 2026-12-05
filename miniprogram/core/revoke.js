/* AUTO-GENERATED from packages/core/src/revoke.js — DO NOT EDIT */
/* 「最近一笔已生效计分」判定与撤回确认对象（PRD 4.8 / 开发文档 5.2、5.4.2）
 * 纯函数，双端可用；L1-18/L1-19 覆盖。
 *
 * 撤回确认对象口径（S1 显式化）：以「撤回回退量」为准 —— 只有本次撤回会让净分发生变化的
 * 玩家才进入确认/展示范围；申报无输赢、本批无记录、金额为 0 的玩家一律不算。
 * 该口径由 rollbackDeltaMap 唯一派生，relatedPlayers 与 affectedPlayers 结果必然一致。
 */
'use strict';

const C = require('./constants');
const score = require('./score');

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

/** 一条记录的回退参与人（字段口径与 score.deltaOf 完全对应） */
function recordPlayers(record) {
  const out = [];
  if (record.type === RECORD_TYPE.PAY || record.type === RECORD_TYPE.CHARGE) {
    if (record.fromOpenid) out.push(record.fromOpenid);
    if (record.toOpenid && record.toOpenid !== record.fromOpenid) out.push(record.toOpenid);
  } else if (record.type === RECORD_TYPE.UNSPECIFIED && record.creatorOpenid) {
    out.push(record.creatorOpenid);
  }
  return out;
}

/**
 * 撤回回退量 map：{ openid: delta }
 * delta 为「这次撤回会让我变多少」（= score.rollbackDeltaOf 累加，符号与净分增量相反），
 * 只含非零项。relatedPlayers 的键集合即由此派生，保证两者口径一致。
 */
function rollbackDeltaMap(unit) {
  const map = Object.create(null);
  if (!unit) return map;
  for (const r of unit.records || []) {
    if (r.status !== RECORD_STATUS.EFFECTIVE) continue;
    for (const oid of recordPlayers(r)) {
      const d = score.rollbackDeltaOf(r, oid);
      if (!d) continue;
      map[oid] = (map[oid] || 0) + d;
    }
  }
  // 同一玩家多条记录可能相互抵消，抵消后为 0 的不算受影响
  for (const oid of Object.keys(map)) if (!map[oid]) delete map[oid];
  return map;
}

/**
 * 撤回确认 / 影响对象（口径唯一来源）
 * @returns {Array<{openid:string, delta:number}>} delta = 回退量（非零）；按 |delta| 降序、
 *   openid 升序稳定排序。unit 为空或无生效记录时返回空数组。
 * @throws {Error & {code:'ERR_STATE_DRIFT'}} 生效记录非空但 Σ|delta|===0，或（整批/指定收付）
 *   Σdelta!==0 时抛，detail.reason 说明原因。
 *   例外：**不属于任何批次的**单笔「不指定收付」是单人自报（只对自己生效），天然不守恒，
 *   故豁免 Σdelta===0 断言。带 batchId 的记录只能是账平批次的记录（apply.js 仅给账平批次写
 *   effective），必须满足 Σdelta===0 —— 否则说明 latestUnit 退化成了单条记录（批次文档缺失 /
 *   列表截断），此时放行会只回退一侧净分，apply.js 的 assertScoresZero 随后抛错而 pending.revoke
 *   永久残留（job-timer 每轮重试失败）。
 */
function affectedPlayers(unit) {
  const records = ((unit && unit.records) || []).filter((r) => r.status === RECORD_STATUS.EFFECTIVE);
  if (!records.length) return [];
  const map = rollbackDeltaMap(unit);
  const openids = Object.keys(map);
  let sum = 0;
  let abs = 0;
  for (const oid of openids) {
    sum += map[oid];
    abs += Math.abs(map[oid]);
  }
  if (abs === 0) throw driftError('revoke_unit_zero_impact', { sum, abs, records: records.length });
  // 只有「记录本身不属于任何批次」的单笔自报才豁免守恒断言（D3 收窄，见上方注释）
  const only = records.length === 1 ? records[0] : null;
  const singleRecordUnit = unit.type === 'record' && !!only;
  const selfSided = singleRecordUnit && only.type === RECORD_TYPE.UNSPECIFIED && !only.batchId;
  if (!selfSided && sum !== 0) {
    // 单笔却有批次归属：必然是账平批次被截断/批次文档缺失导致的单元退化，单独标记便于排障
    const inBatch = singleRecordUnit && !!only.batchId;
    throw driftError(inBatch ? 'revoke_unit_in_batch' : 'revoke_unit_not_conserved', {
      sum,
      abs,
      type: unit.type,
      batchId: inBatch ? only.batchId : null
    });
  }
  return openids
    .map((oid) => ({ openid: oid, delta: map[oid] }))
    .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta) || (a.openid < b.openid ? -1 : a.openid > b.openid ? 1 : 0));
}

function driftError(reason, detail) {
  const e = new Error('ERR_STATE_DRIFT');
  e.code = 'ERR_STATE_DRIFT';
  e.detail = Object.assign({ reason }, detail || {});
  return e;
}

/**
 * 撤回相关玩家（确认范围）：保留既有导出以兼容 guard / view 等调用，
 * 内部改为 rollbackDeltaMap 的键集合 —— 与 affectedPlayers 字符集一致；
 * 若历史代码与新口径出现差异，一律以回退量 delta 为准（零影响玩家不算相关）。
 */
function relatedPlayers(unit) {
  return Object.keys(rollbackDeltaMap(unit));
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

module.exports = { latestUnit, relatedPlayers, rollbackDeltaMap, affectedPlayers, isTargetLatest };
