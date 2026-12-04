'use strict';
const { test } = require('node:test');
const assert = require('node:assert');

const money = require('../../packages/core/src/money');
const validate = require('../../packages/core/src/validate');

test('金额换算：120 分 × 5.00 元/分 = 600.00 元', () => {
  const cents = money.amountCents(120, 500);
  assert.strictEqual(cents, 60000);
  assert.strictEqual(money.formatYuan(cents), '600.00');
});

test('金额换算：1 分 × 0.01 元 = 0.01 元，无浮点误差', () => {
  assert.strictEqual(money.amountCents(1, 1), 1);
  assert.strictEqual(money.formatYuan(1), '0.01');
  assert.strictEqual(money.amountCents(-3, 33), -99);
  assert.strictEqual(money.formatYuan(-99), '-0.99');
});

test('金额符号语义：应收 / 应付 / 0', () => {
  assert.strictEqual(money.amountLabel(100), '应收');
  assert.strictEqual(money.amountLabel(-100), '应付');
  assert.strictEqual(money.amountLabel(0), '—');
  assert.strictEqual(money.amountLabel(null), '—');
});

test('极大值在安全整数内', () => {
  const cents = money.amountCents(999999, 99999999);
  assert.ok(Number.isSafeInteger(cents));
});

test('单价解析：合法输入', () => {
  assert.deepStrictEqual(money.parsePriceToCents('5'), { ok: true, cents: 500 });
  assert.deepStrictEqual(money.parsePriceToCents('0.01'), { ok: true, cents: 1 });
  assert.deepStrictEqual(money.parsePriceToCents('1.5'), { ok: true, cents: 150 });
  assert.deepStrictEqual(money.parsePriceToCents('999.99'), { ok: true, cents: 99999 });
  assert.deepStrictEqual(money.parsePriceToCents('999999.99'), { ok: true, cents: 99999999 });
});

test('单价解析：非法输入', () => {
  for (const bad of ['', '0', '0.00', '-1', '0.001', '1.005', 'abc', '1,5', '.5']) {
    const r = money.parsePriceToCents(bad);
    assert.strictEqual(r.ok, false, `应拒绝 ${bad}`);
    assert.ok(r.code === 'ERR_PRICE_REQUIRED' || r.code === 'ERR_PRICE_FORMAT');
  }
});

test('积分边界：0/负/小数/超限/字符串全部拒绝', () => {
  for (const bad of [0, -1, 1.5, 1000000, '10', null, undefined, NaN]) {
    assert.strictEqual(validate.isValidAmount(bad), false, `应拒绝 ${String(bad)}`);
  }
  assert.strictEqual(validate.isValidAmount(1), true);
  assert.strictEqual(validate.isValidAmount(999999), true);
});

test('积分错误码区分空值与超限', () => {
  assert.strictEqual(validate.amountError(0), 'ERR_AMOUNT_REQUIRED');
  assert.strictEqual(validate.amountError(1000000), 'ERR_AMOUNT_RANGE');
  assert.strictEqual(validate.amountError(12), null);
});

test('昵称：1/16/17 码点与空格', () => {
  assert.strictEqual(validate.nickNameError('阿泰'), null);
  assert.strictEqual(validate.nickNameError('a'.repeat(16)), null);
  assert.strictEqual(validate.nickNameError('a'.repeat(17)), 'ERR_PROFILE_NICK_LONG');
  assert.strictEqual(validate.nickNameError('   '), 'ERR_PROFILE_NICK_EMPTY');
  assert.strictEqual(validate.nickNameError('  阿泰  '), null);
  // emoji 按 1 个码点计，且允许作为昵称
  assert.strictEqual(validate.nickLength('😀'.repeat(16)), 16);
  assert.strictEqual(validate.nickNameError('😀阿泰'), null);
});

test('昵称：非法字符与敏感词', () => {
  assert.strictEqual(validate.nickNameError('<script>'), 'ERR_PROFILE_NICK_INVALID');
  assert.strictEqual(validate.containsSensitive('加微信领红包'), true);
  assert.strictEqual(validate.containsSensitive('阿泰'), false);
});

test('房间号与方向校验', () => {
  assert.strictEqual(validate.isValidCode('123456'), true);
  assert.strictEqual(validate.isValidCode('12345'), false);
  assert.strictEqual(validate.isValidCode(123456), false);
  assert.strictEqual(validate.isValidDirection('credit'), true);
  assert.strictEqual(validate.isValidDirection('both'), false);
});

test('单价区间校验（D-08）', () => {
  assert.strictEqual(validate.isValidUnitPriceCents(1), true);
  assert.strictEqual(validate.isValidUnitPriceCents(99999999), true);
  assert.strictEqual(validate.isValidUnitPriceCents(0), false);
  assert.strictEqual(validate.isValidUnitPriceCents(100000000), false);
  assert.strictEqual(validate.isValidUnitPriceCents(1.5), false);
});
