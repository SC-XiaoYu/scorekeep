/* AUTO-GENERATED from packages/core/src/matching.js — DO NOT EDIT */
/* 确定性贪心配平（PRD 4.7.5 / L1-1）
 * 只用于展示「谁付给谁」，不改变个人净分。
 * 输入 entries: [{openid, direction:'credit'|'debit', amount, seq}]
 * 输出 matchings: [{fromOpenid, toOpenid, amount, seq}]
 */
'use strict';

const { DIRECTION } = require('./constants');

function bySeq(a, b) {
  return (a.seq || 0) - (b.seq || 0);
}

function greedyMatch(entries) {
  const recv = (entries || [])
    .filter((e) => e.direction === DIRECTION.CREDIT && e.amount > 0)
    .sort(bySeq)
    .map((e) => ({ openid: e.openid, left: e.amount, seq: e.seq }));
  const pay = (entries || [])
    .filter((e) => e.direction === DIRECTION.DEBIT && e.amount > 0)
    .sort(bySeq)
    .map((e) => ({ openid: e.openid, left: e.amount, seq: e.seq }));

  const out = [];
  let i = 0;
  let j = 0;
  while (i < recv.length && j < pay.length) {
    const m = Math.min(recv[i].left, pay[j].left);
    if (m > 0) {
      out.push({
        fromOpenid: pay[j].openid,
        toOpenid: recv[i].openid,
        amount: m,
        seq: Math.min(recv[i].seq || 0, pay[j].seq || 0)
      });
    }
    recv[i].left -= m;
    pay[j].left -= m;
    if (recv[i].left === 0) i++;
    if (pay[j].left === 0) j++;
  }
  return out;
}

/** 按方向求和 */
function sumByDirection(entries, direction) {
  return (entries || [])
    .filter((e) => e.direction === direction)
    .reduce((s, e) => s + (Number(e.amount) || 0), 0);
}

/** 批次合计：{creditTotal, debitTotal, diff} */
function batchTotals(entries) {
  const creditTotal = sumByDirection(entries, DIRECTION.CREDIT);
  const debitTotal = sumByDirection(entries, DIRECTION.DEBIT);
  return { creditTotal, debitTotal, diff: creditTotal - debitTotal };
}

/** 条目对净分的影响（credit 为正，debit 为负） */
function deltaByOpenid(entries) {
  const out = Object.create(null);
  for (const e of entries || []) {
    const sign = e.direction === DIRECTION.CREDIT ? 1 : -1;
    out[e.openid] = (out[e.openid] || 0) + sign * (Number(e.amount) || 0);
  }
  return out;
}

module.exports = { greedyMatch, sumByDirection, batchTotals, deltaByOpenid, bySeq };
