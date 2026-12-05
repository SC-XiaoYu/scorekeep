'use strict';
/* S1：撤回确认对象口径（rollbackDeltaMap / affectedPlayers）+ 展示文案（revokeUnitLabel / revokeScopeLines）
 * C-RV1 / C-RV2 / C-RV3 / C-RV4；T16 修复锁：C-RV5（D3 豁免收窄）/ C-RV6（unitAmount 单笔自报不为 0）
 */
const { test } = require('node:test');
const assert = require('node:assert');

const revoke = require('../../packages/core/src/revoke');
const label = require('../../packages/core/src/label');

const T12 = Date.parse('2026-12-04T12:00:00+08:00');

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
      effectiveAt: T12
    },
    over
  );
}

function unitOf(over) {
  return Object.assign({ type: 'record', batchId: null, recordIds: [], records: [] }, over);
}

/** 4 人批次：A 应收 30 / B 应付 20 / C 应付 10 / D 申报无输赢（无记录） */
function fourPlayerBatchUnit() {
  return unitOf({
    type: 'batch',
    batchId: 'b1',
    recordIds: ['u1', 'u2', 'u3'],
    records: [
      rec({ _id: 'u1', seq: 1, type: 'unspecified', direction: 'credit', creatorOpenid: 'A', fromOpenid: null, toOpenid: null, amount: 30, batchId: 'b1' }),
      rec({ _id: 'u2', seq: 2, type: 'unspecified', direction: 'debit', creatorOpenid: 'B', fromOpenid: null, toOpenid: null, amount: 20, batchId: 'b1' }),
      rec({ _id: 'u3', seq: 3, type: 'unspecified', direction: 'debit', creatorOpenid: 'C', fromOpenid: null, toOpenid: null, amount: 10, batchId: 'b1' })
    ]
  });
}

test('C-RV1 批次含无输赢/无记录玩家：该玩家 ∉ affectedPlayers', () => {
  const unit = fourPlayerBatchUnit();
  const affected = revoke.affectedPlayers(unit);
  assert.deepStrictEqual(affected.map((x) => x.openid), ['A', 'B', 'C']);
  assert.ok(!affected.some((x) => x.openid === 'D'), 'D 申报无输赢（无记录）不应进入确认对象');
  assert.ok(revoke.relatedPlayers(unit).indexOf('D') < 0, 'relatedPlayers 与 delta 口径一致');

  // 空单元 / 无生效记录：返回空数组，不抛
  assert.deepStrictEqual(revoke.affectedPlayers(null), []);
  assert.deepStrictEqual(revoke.affectedPlayers(unitOf({ records: [] })), []);
  assert.deepStrictEqual(revoke.affectedPlayers(unitOf({ records: [rec({ status: 'pending_reconcile' })] })), []);
});

test('C-RV2 回退量守恒：Σdelta===0 且 Σ|delta|>0；漂移 unit 抛 ERR_STATE_DRIFT', () => {
  const pay = unitOf({ recordIds: ['r1'], records: [rec({})] });
  const affected = revoke.affectedPlayers(pay);
  assert.strictEqual(affected.reduce((s, x) => s + x.delta, 0), 0, 'Σdelta 必须为 0');
  assert.ok(affected.reduce((s, x) => s + Math.abs(x.delta), 0) > 0, 'Σ|delta| 必须 > 0');

  const map = revoke.rollbackDeltaMap(pay);
  assert.strictEqual(map.A, 10, 'A 付 10 → 撤回后 +10');
  assert.strictEqual(map.B, -10, 'B 收 10 → 撤回后 -10');
  assert.strictEqual(map.C, undefined, '非参与人不在 map 里');

  // 账不守恒：credit 30 / debit 20
  const drifted = unitOf({
    type: 'batch',
    batchId: 'b1',
    recordIds: ['u1', 'u2'],
    records: [
      rec({ _id: 'u1', type: 'unspecified', direction: 'credit', creatorOpenid: 'A', fromOpenid: null, toOpenid: null, amount: 30, batchId: 'b1' }),
      rec({ _id: 'u2', type: 'unspecified', direction: 'debit', creatorOpenid: 'B', fromOpenid: null, toOpenid: null, amount: 20, batchId: 'b1' })
    ]
  });
  assert.throws(
    () => revoke.affectedPlayers(drifted),
    (e) => e.code === 'ERR_STATE_DRIFT' && e.detail && e.detail.reason === 'revoke_unit_not_conserved'
  );

  // 零影响（金额 0）：同样视为漂移，不静默返回空
  const zero = unitOf({ recordIds: ['r0'], records: [rec({ amount: 0 })] });
  assert.throws(
    () => revoke.affectedPlayers(zero),
    (e) => e.code === 'ERR_STATE_DRIFT' && e.detail && e.detail.reason === 'revoke_unit_zero_impact'
  );
});

test('C-RV3 单笔 pay/charge 集合恰为 {from,to}；单笔 unspecified 恰为 {creator}', () => {
  const payUnit = unitOf({ recordIds: ['r1'], records: [rec({})] });
  assert.deepStrictEqual(revoke.affectedPlayers(payUnit).map((x) => x.openid).sort(), ['A', 'B']);

  const chargeUnit = unitOf({
    recordIds: ['r2'],
    records: [rec({ _id: 'r2', type: 'charge', fromOpenid: 'A', toOpenid: 'B' })]
  });
  assert.deepStrictEqual(revoke.affectedPlayers(chargeUnit).map((x) => x.openid).sort(), ['A', 'B']);
  assert.deepStrictEqual(revoke.relatedPlayers(chargeUnit).sort(), ['A', 'B']);

  const specUnit = unitOf({
    recordIds: ['r3'],
    records: [
      rec({ _id: 'r3', type: 'unspecified', direction: 'credit', creatorOpenid: 'C', fromOpenid: null, toOpenid: null })
    ]
  });
  // 单笔不指定收付是单人自报：只影响 creator 本人（credit +10 生效 → 撤回 -10）
  assert.deepStrictEqual(revoke.affectedPlayers(specUnit), [{ openid: 'C', delta: -10 }]);
  assert.deepStrictEqual(revoke.relatedPlayers(specUnit), ['C']);

  // 口径锁定：relatedPlayers 的键集合恒等于 affectedPlayers 的 openid 集合
  for (const unit of [payUnit, chargeUnit, specUnit, fourPlayerBatchUnit()]) {
    assert.deepStrictEqual(
      revoke.relatedPlayers(unit).sort(),
      revoke.affectedPlayers(unit).map((x) => x.openid).sort()
    );
  }
});

test('C-RV4 展示文案：时间 HH:mm + 汇总「分」，影响明细 +/-（ASCII）', () => {
  const batch = { _id: 'b1', status: 'balanced', closedAt: T12, createdAt: T12 - 1000 };
  const view = label.revokeUnitLabel(fourPlayerBatchUnit(), { batch });
  assert.strictEqual(view.typeText, '本次对账');
  assert.strictEqual(view.countText, '3 笔');
  assert.strictEqual(view.timeText, '12:00');
  assert.strictEqual(view.unitAt, T12);
  assert.strictEqual(view.unitAmount, 30);
  assert.strictEqual(view.amountText, '30 分');
  assert.ok(view.text.indexOf('12:00') >= 0 && view.text.indexOf('30 分') >= 0, `unitLabel 需含时间与金额：${view.text}`);
  assert.ok(!/[元¥$]/.test(view.text), '金额只能出现整数「分」');

  // 单笔：取 record.effectiveAt，旧字符串能力保留
  const payView = label.revokeUnitLabel(unitOf({ recordIds: ['r1'], records: [rec({})] }));
  assert.strictEqual(payView.typeText, '指定支付');
  assert.strictEqual(payView.timeText, '12:00');
  assert.strictEqual(payView.unitAmount, 10);
  assert.strictEqual(payView.text, '指定支付 · 12:00 · 10 分');

  // 影响明细：正负号全项目统一 ASCII +/-
  assert.deepStrictEqual(
    label.revokeScopeLines([
      { name: '小A', delta: 30 },
      { name: '小B', delta: -10 },
      { openid: 'C', delta: 0 }
    ]),
    ['小A +30', '小B -10', 'C 0']
  );
});

test('C-RV5 D3 豁免收窄：单笔 unspecified 带 batchId 时不再豁免守恒断言', () => {
  // 有 batchId ⇒ 该记录只能来自账平批次（apply.js 只给账平批次写 effective）；
  // latestUnit 退化为单条记录（批次文档缺失 / 批次列表截断）时放行会导致单边回退 + pending.revoke 残留
  const inBatch = unitOf({
    recordIds: ['u1'],
    records: [
      rec({
        _id: 'u1',
        type: 'unspecified',
        direction: 'credit',
        creatorOpenid: 'C',
        fromOpenid: null,
        toOpenid: null,
        amount: 100,
        batchId: 'bX'
      })
    ]
  });
  assert.throws(
    () => revoke.affectedPlayers(inBatch),
    (e) =>
      e.code === 'ERR_STATE_DRIFT' &&
      e.detail &&
      e.detail.reason === 'revoke_unit_in_batch' &&
      e.detail.batchId === 'bX'
  );

  // 同一记录去掉 batchId（真正的单笔自报）：豁免仍成立，不误伤正常场景
  const selfReport = unitOf({
    recordIds: ['u1'],
    records: [
      rec({
        _id: 'u1',
        type: 'unspecified',
        direction: 'credit',
        creatorOpenid: 'C',
        fromOpenid: null,
        toOpenid: null,
        amount: 100
      })
    ]
  });
  assert.deepStrictEqual(revoke.affectedPlayers(selfReport), [{ openid: 'C', delta: -100 }]);

  // 整批仍在用「不守恒」理由（reason 不得被单笔分支覆盖）
  assert.throws(
    () =>
      revoke.affectedPlayers(
        unitOf({
          type: 'batch',
          batchId: 'b1',
          recordIds: ['u1', 'u2'],
          records: [
            rec({ _id: 'u1', type: 'unspecified', direction: 'credit', creatorOpenid: 'A', fromOpenid: null, toOpenid: null, amount: 30, batchId: 'b1' }),
            rec({ _id: 'u2', type: 'unspecified', direction: 'debit', creatorOpenid: 'B', fromOpenid: null, toOpenid: null, amount: 20, batchId: 'b1' })
          ]
        })
      ),
    (e) => e.code === 'ERR_STATE_DRIFT' && e.detail && e.detail.reason === 'revoke_unit_not_conserved'
  );
});

test('C-RV6 unitAmount = max(Σ正 delta, Σ|负 delta|)：单笔自报 credit 不得恒 0', () => {
  // 单笔自报（无批次）：回退量只有一侧有值（credit 100 生效 → 撤回 -100），取绝对值侧 = 100
  const credit = unitOf({
    recordIds: ['u1'],
    records: [
      rec({
        _id: 'u1',
        type: 'unspecified',
        direction: 'credit',
        creatorOpenid: 'C',
        fromOpenid: null,
        toOpenid: null,
        amount: 100
      })
    ]
  });
  const view = label.revokeUnitLabel(credit);
  assert.strictEqual(view.unitAmount, 100, '单笔 credit 的展示金额不得为 0');
  assert.strictEqual(view.amountText, '100 分');
  assert.strictEqual(view.text, '不指定收付 · 12:00 · 100 分');
  assert.ok(!/[元¥$]/.test(view.text), '金额只能出现整数「分」');

  // 账平批次 pos === neg，结果与改造前一致（= 批次 creditTotal 30）
  const batchView = label.revokeUnitLabel(fourPlayerBatchUnit(), {
    batch: { _id: 'b1', status: 'balanced', closedAt: T12 }
  });
  assert.strictEqual(batchView.unitAmount, 30);
  assert.strictEqual(batchView.text, '本次对账 · 3 笔 · 12:00 · 合计 30 分');

  // 指定支付/收取 pos === neg = 金额，不变
  assert.strictEqual(label.revokeUnitLabel(unitOf({ recordIds: ['r1'], records: [rec({})] })).unitAmount, 10);

  // 组头退化分支（存量 pending 缺 unitAmount）同口径：只有负回退量时不得给 0 / 省略金额
  const legacy = label.revokeScopeSummary({ affected: [{ openid: 'C', delta: -100 }], unitAt: T12 }, { now: T12 });
  assert.strictEqual(legacy.amount, 100);
  assert.ok(legacy.text.indexOf('合计 100 分') >= 0, `退化分支金额错误：${legacy.text}`);
});
