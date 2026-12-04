/* AUTO-GENERATED from packages/cloud-lib/pending.js — DO NOT EDIT */
/* rooms.pending 摘要构造（与明细集合同事务双写，开发文档 3.3.2） */
'use strict';

function emptyPending() {
  return {
    batch: null,
    charge: { count: 0, recordIds: [] },
    revoke: null,
    settlement: null,
    dissolve: null,
    renew: null
  };
}

/** 浅合并 pending（保证所有键存在，watch 增量 merge 依赖键存在） */
function mergePending(pending, patch) {
  return Object.assign(emptyPending(), pending || {}, patch || {});
}

/** 待确认收取入队 */
function enqueueCharge(pending, recordId) {
  const p = mergePending(pending);
  const ids = p.charge.recordIds.slice();
  if (ids.indexOf(recordId) === -1) ids.push(recordId);
  p.charge = { count: ids.length, recordIds: ids };
  return p;
}

/** 待确认收取出队 */
function dequeueCharge(pending, recordId) {
  const p = mergePending(pending);
  const ids = p.charge.recordIds.filter((id) => id !== recordId);
  p.charge = { count: ids.length, recordIds: ids };
  return p;
}

module.exports = { emptyPending, mergePending, enqueueCharge, dequeueCharge };
