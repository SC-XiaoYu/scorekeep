'use strict';
/* R1：组头人称规则（样板 P5-2 四条）+ 组头字段契约 + 时间/「已生效」下移
 * C-R1A 我相关：我在该批净变化 -5 → 「我 支付 5 分」neg；
 * C-R1B 我无关：发起者杨净变化 +20 → 「杨 收到 20 分」pos（绝不显示「我」）；
 * C-R1C 无变化且发起者是我 → 「我 无变化」（不带金额、不带 pos/neg）；
 * C-R1D 我是该批不指定记录申报人但未进入 matchings → 按 entries 方向补算，且不双算；
 * C-R1E 组头字段契约：title/titlePrefix/titleAmount/amountClass/tag/tags/metaText，
 *       metaText =「HH:mm · 已生效」，标题行不含时间。
 */
const { test } = require('node:test');
const assert = require('node:assert');

const label = require('../../packages/core/src/label');

const NICKS = { A: '', B: '杨', C: '微信用户' };
/** 昵称解析：发起者取不到昵称时由 label 回落为「发起者」 */
const nameOf = (oid) => NICKS[oid] || '';

test('C-R1A 组头人称·我相关：我在该批净变化 -5 → 我 支付 5 分（neg）', () => {
  const batch = {
    status: 'balanced',
    initiatorOpenid: 'A',
    creditTotal: 20,
    debitTotal: 20,
    matchings: [
      { fromOpenid: 'A', toOpenid: 'B', amount: 5 },
      { fromOpenid: 'C', toOpenid: 'B', amount: 15 }
    ],
    entries: [
      { openid: 'A', direction: 'debit', amount: 5 },
      { openid: 'B', direction: 'credit', amount: 20 },
      { openid: 'C', direction: 'debit', amount: 15 }
    ]
  };
  const meta = label.recordGroupMeta(batch, { meOpenid: 'A', nameOf, timeText: '12:20' });
  assert.strictEqual(meta.title, '我 支付 5 分');
  assert.strictEqual(meta.titlePrefix, '我 支付 ');
  assert.strictEqual(meta.titleAmount, 5);
  assert.strictEqual(meta.amountClass, 'neg');
  assert.strictEqual(meta.personIsMe, true);
  assert.strictEqual(meta.noChange, false);
  // matchings 已含 A 时不再叠加 entries（否则会双算成 -10）
  assert.strictEqual(label.batchPersonMeta(batch, { meOpenid: 'A', nameOf }).amount, -5);
});

test('C-R1B 组头人称·我无关：发起者杨净变化 +20 → 杨 收到 20 分（pos），绝不显示「我」', () => {
  const batch = {
    status: 'balanced',
    initiatorOpenid: 'B',
    matchings: [{ fromOpenid: 'C', toOpenid: 'B', amount: 20 }]
  };
  const meta = label.recordGroupMeta(batch, { meOpenid: 'A', nameOf, timeText: '11:20' });
  assert.strictEqual(meta.title, '杨 收到 20 分');
  assert.strictEqual(meta.titlePrefix, '杨 收到 ');
  assert.strictEqual(meta.titleAmount, 20);
  assert.strictEqual(meta.amountClass, 'pos');
  assert.strictEqual(meta.personIsMe, false);
  assert.ok(meta.title.indexOf('我') < 0, `我无关时不得显示「我」：${meta.title}`);
  assert.ok(meta.title !== '对账' && meta.title.trim() !== '', '人称不得回落成「对账」或空白');

  // 发起者昵称取不到（成员已退出 / 客户端批次视图缺 initiatorOpenid）→ 固定「发起者」
  const unknown = label.batchPersonMeta(
    { initiatorOpenid: 'X', matchings: [{ fromOpenid: 'C', toOpenid: 'X', amount: 8 }] },
    { meOpenid: 'A', nameOf }
  );
  assert.strictEqual(unknown.title, '发起者 收到 8 分');
  assert.strictEqual(unknown.amountClass, 'pos');
});

test('C-R1C 组头人称·无变化且发起者是我 → 我 无变化（不带金额字段）', () => {
  const batch = {
    status: 'balanced',
    initiatorOpenid: 'A',
    matchings: [{ fromOpenid: 'C', toOpenid: 'B', amount: 10 }]
  };
  const meta = label.recordGroupMeta(batch, { meOpenid: 'A', nameOf, timeText: '10:58' });
  assert.strictEqual(meta.title, '我 无变化');
  assert.strictEqual(meta.titlePrefix, '我 无变化');
  assert.strictEqual(meta.titleAmount, null, '无变化不得带金额');
  assert.strictEqual(meta.amountClass, '', '无变化不得带 pos/neg');
  assert.ok(meta.title.indexOf('分') < 0, `无变化不得出现金额单位：${meta.title}`);
  assert.strictEqual(meta.noChange, true);

  // 我无记录、发起者也不详 → 「发起者 无变化」（同样不带金额）
  const orphan = label.batchPersonMeta({ matchings: [{ fromOpenid: 'B', toOpenid: 'C', amount: 10 }] }, { meOpenid: 'A', nameOf });
  assert.strictEqual(orphan.title, '发起者 无变化');
  assert.strictEqual(orphan.titleAmount, null);
});

test('C-R1D 我是该批不指定记录申报人（未进入 matchings）→ 按 entries 方向补算净变化', () => {
  // 账不平批次：matchings 为空，只有 entries（我是申报人）
  const unbalanced = {
    status: 'cancelled',
    closeTrigger: 'unbalanced',
    initiatorOpenid: 'A',
    matchings: [],
    entries: [
      { openid: 'A', direction: 'credit', amount: 7 },
      { openid: 'B', direction: 'debit', amount: 5 }
    ]
  };
  const meta = label.batchPersonMeta(unbalanced, { meOpenid: 'A', nameOf });
  assert.strictEqual(meta.title, '我 收到 7 分');
  assert.strictEqual(meta.amountClass, 'pos');
  assert.strictEqual(meta.amount, 7);

  // 净变化口径：正 = 收到、负 = 支付
  const net = label.batchNetByOpenid(unbalanced);
  assert.strictEqual(net.A, 7);
  assert.strictEqual(net.B, -5);
});

test('C-R1E 组头字段契约：与记录行同名字段 + metaText=HH:mm · 已生效 + 标题行无时间', () => {
  const batch = {
    status: 'balanced',
    initiatorOpenid: 'A',
    matchings: [{ fromOpenid: 'A', toOpenid: 'B', amount: 5 }]
  };
  const meta = label.recordGroupMeta(batch, { meOpenid: 'A', nameOf, timeText: '12:20' });
  assert.strictEqual(meta.title, '我 支付 5 分');
  assert.strictEqual(meta.tag, '对账');
  assert.deepStrictEqual(meta.tags, ['对账']);
  assert.strictEqual(meta.metaText, '12:20 · 已生效');
  assert.ok(/^\d{2}:\d{2} · 已生效$/.test(meta.metaText), `metaText 形态不符：${meta.metaText}`);
  assert.ok(meta.title.indexOf('12:20') < 0, '组头标题行不得再含时间');
  assert.ok(!/[\u00A5$]/.test(meta.title) && meta.title.indexOf('\u5143') < 0, '金额单位只能是「分」');
  // 调用方未给 timeText 时只输出状态文案，不输出脏时间
  const noTime = label.recordGroupMeta(batch, { meOpenid: 'A', nameOf });
  assert.strictEqual(noTime.metaText, '已生效');
});
