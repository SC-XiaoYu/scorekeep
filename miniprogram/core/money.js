/* AUTO-GENERATED from packages/core/src/money.js — DO NOT EDIT */
/* 金额换算：全程整数「分」，禁止浮点入库（ADR-07）
 * netScore 单位=积分；unitPriceCents 单位=分钱/积分；amountCents 单位=分钱。
 */
'use strict';

/**
 * 单人金额（分钱）= 净分 × 单价，四舍五入到分
 * @param {number} netScore
 * @param {number|null} unitPriceCents
 * @returns {number|null}
 */
function amountCents(netScore, unitPriceCents) {
  if (unitPriceCents === null || unitPriceCents === undefined) return null;
  return Math.round(Number(netScore) * Number(unitPriceCents));
}

/** 金额展示：120 -> "1.20"（元） */
function formatYuan(cents) {
  if (cents === null || cents === undefined) return '';
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(Math.round(cents));
  return sign + (abs / 100).toFixed(2);
}

/** 净分展示：+120 / -40 / 0 */
function formatScore(score) {
  const n = Number(score) || 0;
  if (n > 0) return '+' + n;
  return String(n);
}

/** 金额语义：正=应收、负=应付、0=无 */
function amountLabel(cents) {
  if (cents === null || cents === undefined) return '—';
  if (cents > 0) return '应收';
  if (cents < 0) return '应付';
  return '—';
}

/**
 * 把用户输入的单价字符串解析成整数分
 * 允许 1~2 位小数，必须 > 0，上限 MAX_PRICE_CENTS
 * @returns {{ok:boolean, cents?:number, code?:string}}
 */
function parsePriceToCents(input) {
  const raw = String(input === null || input === undefined ? '' : input).trim();
  if (raw === '') return { ok: false, code: 'ERR_PRICE_REQUIRED' };
  if (!/^\d+(\.\d{1,2})?$/.test(raw)) return { ok: false, code: 'ERR_PRICE_FORMAT' };
  const [intPart, decPart = ''] = raw.split('.');
  const cents = Number(intPart) * 100 + Number((decPart + '00').slice(0, 2));
  if (!Number.isSafeInteger(cents) || cents <= 0) return { ok: false, code: 'ERR_PRICE_REQUIRED' };
  if (cents > 99999999) return { ok: false, code: 'ERR_PRICE_FORMAT' };
  return { ok: true, cents };
}

/** 单价展示：100 -> "1.00"（元/分） */
function formatPrice(cents) {
  if (cents === null || cents === undefined) return '';
  return (Math.round(cents) / 100).toFixed(2);
}

/** 兑换合计：{creditCents, debitCents}（正负各自求和，不应再次相加） */
function totalsOf(players, unitPriceCents) {
  let creditCents = 0;
  let debitCents = 0;
  for (const p of players || []) {
    const c = amountCents(p.netScore, unitPriceCents);
    if (c === null) continue;
    if (c > 0) creditCents += c;
    else debitCents += -c;
  }
  return { creditCents, debitCents };
}

module.exports = {
  amountCents,
  formatYuan,
  formatScore,
  amountLabel,
  parsePriceToCents,
  formatPrice,
  totalsOf
};
