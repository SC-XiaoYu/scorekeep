'use strict';
const { test } = require('node:test');
const assert = require('node:assert');

const time = require('../../packages/core/src/time');
const label = require('../../packages/core/src/label');

test('上海日期：跨日/跨月/跨年', () => {
  // 2026-12-31 16:00 UTC = 2026-01-01 00:00 +08
  assert.strictEqual(time.shanghaiDate(Date.UTC(2026, 11, 31, 16, 0, 0)), '2027-01-01');
  assert.strictEqual(time.shanghaiDate(Date.UTC(2026, 11, 4, 15, 59, 59)), '2026-12-04');
  assert.strictEqual(time.shanghaiDate(Date.UTC(2026, 11, 4, 16, 0, 0)), '2026-12-05');
  assert.strictEqual(time.shanghaiDate(Date.UTC(2026, 1, 28, 17, 0, 0)), '2026-03-01');
});

test('在线判定边界 89s / 90s / 91s', () => {
  const at = 1000000000;
  assert.strictEqual(time.isOnline({ page: 'room', at: at - 89000 }, at), true);
  assert.strictEqual(time.isOnline({ page: 'room', at: at - 90000 }, at), true);
  assert.strictEqual(time.isOnline({ page: 'room', at: at - 91000 }, at), false);
  assert.strictEqual(time.isOnline({ page: 'other', at }, at), false);
  assert.strictEqual(time.isOnline(null, at), false);
});

test('倒计时与时钟偏移', () => {
  assert.strictEqual(time.remainMs(10000, 0, 1000), 9000);
  assert.strictEqual(time.remainMs(10000, 500, 1000), 8500);
  assert.strictEqual(time.remainMs(1000, 0, 5000), 0);
  assert.strictEqual(time.countdownText(29000), '00:29');
  assert.strictEqual(time.countdownText(5 * 60000 + 1000), '05:01');
  assert.strictEqual(time.countdownText(0), '00:00');
});

test('月份区间与月份偏移', () => {
  assert.deepStrictEqual(time.monthRange('2026-12'), { start: '2026-12-01', end: '2026-12-31' });
  assert.strictEqual(time.shiftMonth('2026-12', 1), '2027-01');
  assert.strictEqual(time.shiftMonth('2026-01', -1), '2025-12');
  assert.strictEqual(time.daysInMonth('2026-02'), 28);
  assert.strictEqual(time.daysInMonth('2024-02'), 29);
  assert.strictEqual(time.firstWeekday('2026-12'), 2); // 2026-12-01 周二
});

test('记录时间：当日 HH:mm / 跨日 MM-DD HH:mm', () => {
  const base = Date.UTC(2026, 11, 4, 4, 0, 0); // 上海 12:00
  const same = Date.UTC(2026, 11, 4, 2, 5, 0); // 上海 10:05
  const other = Date.UTC(2026, 11, 3, 2, 5, 0); // 上海 12-03 10:05
  assert.strictEqual(time.recordTimeText(same, base), '10:05');
  assert.strictEqual(time.recordTimeText(other, base), '12-03 10:05');
});

test('房号标签优先级：解散投票 > 结算中 > 对账中 > 冷却 > 进行中', () => {
  const now = 1000;
  assert.deepStrictEqual(label.roomLabels({ status: 'dissolving' }, { now })[0].text, '解散投票中');
  assert.deepStrictEqual(label.roomLabels({ status: 'settling' }, { now })[0].text, '结算中');
  assert.deepStrictEqual(label.roomLabels({ status: 'settled' }, { now })[0].text, '已结算');
  assert.deepStrictEqual(
    label.roomLabels({ status: 'playing' }, { now, hasActiveBatch: true })[0].text,
    '对账中'
  );
  assert.deepStrictEqual(
    label.roomLabels({ status: 'playing', ownerDissolveCooldownUntil: now + 1 }, { now })[0].text,
    '解散冷却中'
  );
  assert.deepStrictEqual(label.roomLabels({ status: 'playing' }, { now })[0].text, '进行中');
  assert.deepStrictEqual(label.roomLabels({ status: 'closed' }, { now })[0].text, '已解散');
});

test('结算方式标签', () => {
  assert.strictEqual(label.settleModeText({ settleMode: 'score' }), '只记分');
  assert.strictEqual(label.settleModeText({ settleMode: 'money', unitPriceCents: 100 }), '按分换算 · 1.00 元/分');
});

test('记录状态文案与划线语义', () => {
  assert.strictEqual(label.recordStatusMeta('pending_confirm').text, '待确认');
  assert.strictEqual(label.recordStatusMeta('pending_reconcile').text, '待对账');
  assert.strictEqual(label.recordStatusMeta('effective').counted, true);
  assert.strictEqual(label.recordStatusMeta('rejected').strike, true);
  assert.strictEqual(label.recordStatusMeta('unbalanced_cancelled').tone, 'danger');
  assert.strictEqual(label.recordStatusMeta('revoked').strike, true);
  const derived = label.recordStatusMeta('effective', true);
  assert.strictEqual(derived.text, '撤回待确认');
  assert.strictEqual(derived.counted, true);
});

test('记录主文案：我/他人 + 三种类型', () => {
  const names = { B: '张三', C: '李四' };
  const nameOf = (id) => names[id] || id;
  assert.strictEqual(
    label.recordMainText({ type: 'pay', fromOpenid: 'A', toOpenid: 'B', amount: 30 }, 'A', nameOf),
    '我 付 张三 30 分'
  );
  assert.strictEqual(
    label.recordMainText({ type: 'pay', fromOpenid: 'B', toOpenid: 'A', amount: 30 }, 'A', nameOf),
    '张三 付 我 30 分'
  );
  assert.strictEqual(
    label.recordMainText({ type: 'charge', fromOpenid: 'B', toOpenid: 'A', amount: 30 }, 'A', nameOf),
    '我 收 张三 30 分'
  );
  assert.strictEqual(
    label.recordMainText({ type: 'unspecified', creatorOpenid: 'A', direction: 'credit', amount: 50 }, 'A', nameOf),
    '我 应收 50 分'
  );
  assert.strictEqual(
    label.recordMainText({ type: 'unspecified', creatorOpenid: 'B', direction: 'debit', amount: 50 }, 'A', nameOf),
    '张三 应付 50 分'
  );
});
