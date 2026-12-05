/* T57 结算结果当前用户口径：毛收入/毛支出推导 + 净得/净付/相抵 + 两种模式文案
 * 纯函数单测，不依赖小程序运行时。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');

const label = require('../../packages/core/src/label');

function rec(type, from, to, amount, opts) {
  const o = opts || {};
  return {
    _id: o.id || `${type}-${from}-${to}-${amount}`,
    type,
    status: o.status || 'effective',
    fromOpenid: from || null,
    toOpenid: to || null,
    creatorOpenid: o.creator || from || to || null,
    amount,
    batchId: o.batchId || '',
    direction: o.direction || null
  };
}

function batch(batchId, opts) {
  const o = opts || {};
  return {
    _id: batchId,
    batchId,
    status: o.status || 'balanced',
    entries: o.entries || [],
    matchings: o.matchings || []
  };
}

test('毛收入/毛支出：指定支付/收取按 from/to 汇总，只计生效记录', () => {
  const records = [
    rec('pay', 'A', 'B', 30), // B 收入 30
    rec('pay', 'B', 'C', 10), // B 支出 10
    rec('charge', 'C', 'B', 5), // 收款方发起：B 收入 5
    rec('pay', 'A', 'B', 99, { status: 'pending_confirm' }), // 未生效不计
    rec('pay', 'A', 'B', 88, { status: 'rejected' }), // 已拒绝不计
    rec('pay', 'A', 'B', 77, { status: 'revoked' }) // 已撤回不计
  ];
  const flow = label.settlementFlow({ meOpenid: 'B', settleMode: 'score', records, batches: [] });
  assert.strictEqual(flow.incomeScore, 35);
  assert.strictEqual(flow.expenseScore, 10);
  assert.strictEqual(flow.netScore, 25);
  assert.strictEqual(flow.source, 'records');
});

test('毛收入/毛支出：不指定收付按账平批次 matchings 汇总，同批只算一次', () => {
  const b1 = batch('b1', {
    entries: [
      { openid: 'A', direction: 'credit', amount: 100 },
      { openid: 'B', direction: 'credit', amount: 50 },
      { openid: 'C', direction: 'debit', amount: 150 }
    ],
    matchings: [
      { fromOpenid: 'C', toOpenid: 'A', amount: 100 },
      { fromOpenid: 'C', toOpenid: 'B', amount: 50 }
    ]
  });
  const records = [
    rec('unspecified', null, null, 100, { creator: 'A', batchId: 'b1', direction: 'credit' }),
    rec('unspecified', null, null, 50, { creator: 'B', batchId: 'b1', direction: 'credit' }),
    rec('unspecified', null, null, 150, { creator: 'C', batchId: 'b1', direction: 'debit' })
  ];
  const bFlow = label.settlementFlow({ meOpenid: 'B', settleMode: 'score', records, batches: [b1] });
  assert.strictEqual(bFlow.incomeScore, 50, 'B 收到 50，且同批 matchings 不重复累加');
  assert.strictEqual(bFlow.expenseScore, 0);
  assert.strictEqual(bFlow.netScore, 50);

  const cFlow = label.settlementFlow({ meOpenid: 'C', settleMode: 'score', records, batches: [b1] });
  assert.strictEqual(cFlow.incomeScore, 0);
  assert.strictEqual(cFlow.expenseScore, 150);
  assert.strictEqual(cFlow.netScore, -150);

  // 批次缺 matchings（旧数据/账不平）：回退该批申报方向
  const b2 = batch('b2', { entries: [{ openid: 'B', direction: 'credit', amount: 20 }], matchings: [] });
  const fallbackRecords = [rec('unspecified', null, null, 20, { creator: 'B', batchId: 'b2', direction: 'credit' })];
  const fallback = label.settlementFlow({ meOpenid: 'B', settleMode: 'score', records: fallbackRecords, batches: [b2] });
  assert.strictEqual(fallback.incomeScore, 20);
  assert.strictEqual(fallback.expenseScore, 0);
});

test('混合场景：指定收付 + 不指定对账 + 无效记录', () => {
  const b1 = batch('b1', {
    entries: [
      { openid: 'A', direction: 'debit', amount: 30 },
      { openid: 'B', direction: 'credit', amount: 30 }
    ],
    matchings: [{ fromOpenid: 'A', toOpenid: 'B', amount: 30 }]
  });
  const records = [
    rec('pay', 'A', 'B', 20), // B 收入 20
    rec('charge', 'C', 'B', 15), // B 收入 15
    rec('pay', 'B', 'A', 5), // B 支出 5
    rec('pay', 'A', 'B', 99, { status: 'pending_reconcile' }), // 不计
    rec('unspecified', null, null, 30, { creator: 'A', batchId: 'b1', direction: 'debit' }),
    rec('unspecified', null, null, 30, { creator: 'B', batchId: 'b1', direction: 'credit' })
  ];
  const flow = label.settlementFlow({ meOpenid: 'B', settleMode: 'score', records, batches: [b1] });
  assert.strictEqual(flow.incomeScore, 65); // 20 + 15 + 30
  assert.strictEqual(flow.expenseScore, 5);
  assert.strictEqual(flow.netScore, 60);
});

test('数据来源优先 settlement/result 的显式流水，不被记录重复覆盖', () => {
  const records = [rec('pay', 'A', 'B', 10)];
  const byMatchings = label.settlementFlow({
    meOpenid: 'B',
    settleMode: 'score',
    result: { matchings: [{ fromOpenid: 'A', toOpenid: 'B', amount: 40 }] },
    records
  });
  assert.strictEqual(byMatchings.source, 'result');
  assert.strictEqual(byMatchings.incomeScore, 40);
  assert.strictEqual(byMatchings.expenseScore, 0);

  const byPlayer = label.settlementFlow({
    meOpenid: 'B',
    settleMode: 'score',
    result: { players: [{ openid: 'B', incomeScore: 25, expenseScore: 5 }] },
    records
  });
  assert.strictEqual(byPlayer.incomeScore, 25);
  assert.strictEqual(byPlayer.expenseScore, 5);
});

test('money 模式文案：净得/净付/相抵，金额恒两位小数且只用「元」', () => {
  const records = [rec('pay', 'A', 'B', 30), rec('pay', 'B', 'C', 10), rec('charge', 'C', 'B', 5)];
  const gain = label.settlementFlowText(
    label.settlementFlow({ meOpenid: 'B', settleMode: 'money', unitPriceCents: 100, records })
  );
  assert.strictEqual(gain, '收入 35.00 元 · 支出 10.00 元 · 净得 25.00 元');
  assert.ok(!/[¥$]/.test(gain), '不得出现 ¥/$');
  assert.ok(/元/.test(gain), '金额单位只用「元」');

  const payRecords = [rec('pay', 'A', 'B', 5), rec('pay', 'B', 'C', 15)];
  const pay = label.settlementFlowText(
    label.settlementFlow({ meOpenid: 'B', settleMode: 'money', unitPriceCents: 100, records: payRecords })
  );
  assert.strictEqual(pay, '收入 5.00 元 · 支出 15.00 元 · 净付 10.00 元');

  const even = label.settlementFlowText(
    label.settlementFlow({ meOpenid: 'B', settleMode: 'money', unitPriceCents: 100, records: [rec('pay', 'A', 'B', 5), rec('pay', 'B', 'C', 5)] })
  );
  assert.strictEqual(even, '收入 5.00 元 · 支出 5.00 元 · 收支相抵');

  // 单价换算：33 分/分 × 3 分 = 99 分 = 0.99 元（整数分换算，无浮点误差）
  const converted = label.settlementFlow({ meOpenid: 'B', settleMode: 'money', unitPriceCents: 33, records: [rec('pay', 'A', 'B', 3)] });
  assert.strictEqual(converted.incomeCents, 99);
  assert.strictEqual(label.settlementFlowText(converted), '收入 0.99 元 · 支出 0.00 元 · 净得 0.99 元');
});

test('score 模式文案：收到/付出/净得/净付/相抵', () => {
  const records = [rec('pay', 'A', 'B', 30), rec('pay', 'B', 'C', 10)];
  const gain = label.settlementFlowText(
    label.settlementFlow({ meOpenid: 'B', settleMode: 'score', records })
  );
  assert.strictEqual(gain, '收到 30 分 · 付出 10 分 · 净得 20 分');

  const pay = label.settlementFlowText(
    label.settlementFlow({ meOpenid: 'B', settleMode: 'score', records: [rec('pay', 'A', 'B', 2), rec('pay', 'B', 'C', 7)] })
  );
  assert.strictEqual(pay, '收到 2 分 · 付出 7 分 · 净付 5 分');

  const even = label.settlementFlowText(label.settlementFlow({ meOpenid: 'B', settleMode: 'score', records: [] }));
  assert.strictEqual(even, '收到 0 分 · 付出 0 分 · 收支相抵');
});
