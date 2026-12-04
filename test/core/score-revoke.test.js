'use strict';
const { test } = require('node:test');
const assert = require('node:assert');

const score = require('../../packages/core/src/score');
const revoke = require('../../packages/core/src/revoke');

function rec(over) {
  return Object.assign(
    {
      _id: 'r1',
      seq: 1,
      type: 'pay',
      status: 'effective',
      amount: 10,
      fromOpenid: 'A',
      toOpenid: 'B',
      creatorOpenid: 'A',
      direction: null,
      batchId: null,
      effectiveAt: 1000
    },
    over
  );
}

test('三种类型生效/撤回的净分符号', () => {
  const pay = rec({});
  assert.strictEqual(score.deltaOf(pay, 'A'), -10);
  assert.strictEqual(score.deltaOf(pay, 'B'), 10);
  assert.strictEqual(score.deltaOf(pay, 'C'), 0);

  const charge = rec({ _id: 'r2', type: 'charge', fromOpenid: 'A', toOpenid: 'B' });
  assert.strictEqual(score.deltaOf(charge, 'B'), 10);
  assert.strictEqual(score.deltaOf(charge, 'A'), -10);

  const credit = rec({ _id: 'r3', type: 'unspecified', direction: 'credit', creatorOpenid: 'C', fromOpenid: null, toOpenid: null });
  assert.strictEqual(score.deltaOf(credit, 'C'), 10);
  const debit = rec({ _id: 'r4', type: 'unspecified', direction: 'debit', creatorOpenid: 'C', fromOpenid: null, toOpenid: null });
  assert.strictEqual(score.deltaOf(debit, 'C'), -10);

  // 未生效不计入
  assert.strictEqual(score.deltaOf(rec({ status: 'pending_reconcile' }), 'B'), 0);
  assert.strictEqual(score.rollbackDeltaOf(pay, 'A'), 10);
});

test('批次整批生效：合计为 0，整批撤回后回到原值', () => {
  const batch = [
    rec({ _id: 'u1', type: 'unspecified', direction: 'credit', creatorOpenid: 'A', fromOpenid: null, toOpenid: null, amount: 50 }),
    rec({ _id: 'u2', type: 'unspecified', direction: 'debit', creatorOpenid: 'B', fromOpenid: null, toOpenid: null, amount: 50 })
  ];
  const map = score.netScores(batch);
  assert.strictEqual(map.A, 50);
  assert.strictEqual(map.B, -50);
  assert.strictEqual(score.sumMap(map), 0);

  const afterRollback = score.netScores(batch.map((r) => Object.assign({}, r, { status: 'revoked' })));
  assert.strictEqual(afterRollback.A || 0, 0);
  assert.strictEqual(afterRollback.B || 0, 0);
});

test('Σ=0 断言成功与失败', () => {
  assert.strictEqual(score.assertSumZero([{ netScore: 50 }, { netScore: -50 }]), true);
  assert.throws(() => score.assertSumZero([{ netScore: 1 }]), (e) => e.code === 'ERR_INVARIANT_BROKEN' && e.detail.sum === 1);
});

test('最近一笔：按 effectiveAt + seq 取最新单笔', () => {
  const records = [
    rec({ _id: 'a', seq: 1, effectiveAt: 1000 }),
    rec({ _id: 'b', seq: 2, effectiveAt: 2000 }),
    rec({ _id: 'c', seq: 3, effectiveAt: 2000 })
  ];
  const unit = revoke.latestUnit(records);
  assert.strictEqual(unit.type, 'record');
  assert.deepStrictEqual(unit.recordIds, ['c']);
  assert.deepStrictEqual(revoke.relatedPlayers(unit).sort(), ['A', 'B']);
});

test('最近一笔为账平批次时整批命中（含多笔、按 seq 升序）', () => {
  const records = [
    rec({ _id: 'u1', seq: 1, type: 'unspecified', direction: 'credit', creatorOpenid: 'A', fromOpenid: null, toOpenid: null, amount: 30, batchId: 'b1', effectiveAt: 1000 }),
    rec({ _id: 'u2', seq: 2, type: 'unspecified', direction: 'debit', creatorOpenid: 'B', fromOpenid: null, toOpenid: null, amount: 20, batchId: 'b1', effectiveAt: 1000 }),
    rec({ _id: 'u3', seq: 3, type: 'unspecified', direction: 'credit', creatorOpenid: 'C', fromOpenid: null, toOpenid: null, amount: 10, batchId: 'b1', effectiveAt: 1000 }),
    rec({ _id: 'old', seq: 0, type: 'pay', effectiveAt: 500 })
  ];
  const batches = [{ _id: 'b1', status: 'balanced' }];
  const unit = revoke.latestUnit(records, batches);
  assert.strictEqual(unit.type, 'batch');
  assert.strictEqual(unit.batchId, 'b1');
  assert.deepStrictEqual(unit.recordIds, ['u1', 'u2', 'u3']);
  assert.strictEqual(unit.unitSeq, 3);
  assert.deepStrictEqual(revoke.relatedPlayers(unit).sort(), ['A', 'B', 'C']);
});

test('无生效记录时无计分单元（撤回入口不渲染）', () => {
  assert.strictEqual(revoke.latestUnit([rec({ status: 'pending_confirm' })]), null);
  assert.strictEqual(revoke.isTargetLatest(null, 'record', 'x'), false);
});

test('目标是否为最新单元', () => {
  const records = [rec({ _id: 'a', effectiveAt: 100 }), rec({ _id: 'b', seq: 2, effectiveAt: 200 })];
  const unit = revoke.latestUnit(records);
  assert.strictEqual(revoke.isTargetLatest(unit, 'record', 'b'), true);
  assert.strictEqual(revoke.isTargetLatest(unit, 'record', 'a'), false);
  assert.strictEqual(revoke.isTargetLatest(unit, 'batch', 'b1'), false);
});

test('待确认撤回不影响「最近一笔」判定（记录仍 effective）', () => {
  const records = [rec({ _id: 'a', effectiveAt: 100 }), rec({ _id: 'b', seq: 2, effectiveAt: 200 })];
  const unit = revoke.latestUnit(records);
  assert.deepStrictEqual(unit.recordIds, ['b']);
});
