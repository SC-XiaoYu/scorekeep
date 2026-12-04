'use strict';
const { test } = require('node:test');
const assert = require('node:assert');

const { greedyMatch, batchTotals, deltaByOpenid, sumByDirection } = require('../../packages/core/src/matching');

test('PRD 4.7.5 官方示例：A应收30 B应付22 C应收5 D应付13', () => {
  const entries = [
    { openid: 'A', direction: 'credit', amount: 30, seq: 1 },
    { openid: 'B', direction: 'debit', amount: 22, seq: 2 },
    { openid: 'C', direction: 'credit', amount: 5, seq: 3 },
    { openid: 'D', direction: 'debit', amount: 13, seq: 4 }
  ];
  const t = batchTotals(entries);
  assert.strictEqual(t.creditTotal, 35);
  assert.strictEqual(t.debitTotal, 35);
  assert.strictEqual(t.diff, 0);
  assert.deepStrictEqual(greedyMatch(entries), [
    { fromOpenid: 'B', toOpenid: 'A', amount: 22, seq: 1 },
    { fromOpenid: 'D', toOpenid: 'A', amount: 8, seq: 1 },
    { fromOpenid: 'D', toOpenid: 'C', amount: 5, seq: 3 }
  ]);
});

test('输入乱序不改变结果（按 seq 排序）', () => {
  const sorted = [
    { openid: 'A', direction: 'credit', amount: 10, seq: 1 },
    { openid: 'B', direction: 'debit', amount: 10, seq: 2 }
  ];
  const shuffled = [sorted[1], sorted[0]];
  assert.deepStrictEqual(greedyMatch(shuffled), greedyMatch(sorted));
});

test('不平衡输入不生成多余匹配', () => {
  const out = greedyMatch([
    { openid: 'A', direction: 'credit', amount: 50, seq: 1 },
    { openid: 'B', direction: 'debit', amount: 20, seq: 2 }
  ]);
  assert.strictEqual(out.length, 1);
  assert.strictEqual(out[0].amount, 20);
});

test('属性：随机平衡输入，匹配总额守恒且每人净流一致', () => {
  for (let round = 0; round < 200; round++) {
    const n = 2 + Math.floor(Math.random() * 8);
    const openids = Array.from({ length: n }, (_, i) => 'p' + i);
    const creditTarget = 1 + Math.floor(Math.random() * 500);
    // 构造应收：随机切分 creditTarget
    const creditEntries = openids.map((openid, i) => ({
      openid,
      direction: 'credit',
      amount: i === n - 1 ? 0 : Math.floor(Math.random() * creditTarget / n) + 1,
      seq: i + 1
    }));
    const creditSum = creditEntries.reduce((s, e) => s + e.amount, 0);
    creditEntries[n - 1].amount = creditTarget - creditSum;
    if (creditEntries[n - 1].amount <= 0) continue;

    const debitTarget = creditTarget;
    const debitEntries = openids.map((openid, i) => ({
      openid,
      direction: 'debit',
      amount: i === n - 1 ? 0 : Math.floor(Math.random() * debitTarget / n) + 1,
      seq: n + i + 1
    }));
    const debitSum = debitEntries.reduce((s, e) => s + e.amount, 0);
    debitEntries[n - 1].amount = debitTarget - debitSum;
    if (debitEntries[n - 1].amount <= 0) continue;

    const entries = creditEntries.concat(debitEntries);
    const m = greedyMatch(entries);
    assert.strictEqual(
      m.reduce((s, x) => s + x.amount, 0),
      creditTarget,
      '匹配总额应等于应收合计'
    );
    // 每人的匹配净流 = 其条目方向金额
    const flow = {};
    for (const x of m) {
      flow[x.fromOpenid] = (flow[x.fromOpenid] || 0) - x.amount;
      flow[x.toOpenid] = (flow[x.toOpenid] || 0) + x.amount;
    }
    for (const oid of openids) {
      assert.strictEqual(flow[oid] || 0, deltaByOpenid(entries)[oid] || 0, '匹配净流应等于本人条目');
    }
  }
});

test('sumByDirection 空输入为 0', () => {
  assert.strictEqual(sumByDirection([], 'credit'), 0);
  assert.strictEqual(sumByDirection(undefined, 'debit'), 0);
});
