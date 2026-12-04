/* 展示格式化（分数/金额/时间/状态），统一调用 core，避免两端口径漂移 */
'use strict';

const money = require('../core/money');
const time = require('../core/time');
const label = require('../core/label');

function score(n) {
  return money.formatScore(n);
}

function scoreClass(n) {
  const v = Number(n) || 0;
  if (v > 0) return 'pos';
  if (v < 0) return 'neg';
  return 'zero';
}

function yuan(cents) {
  return money.formatYuan(cents);
}

function price(cents) {
  return money.formatPrice(cents);
}

function amountLabel(cents) {
  return money.amountLabel(cents);
}

function timeText(ms, base) {
  return time.recordTimeText(ms, base || Date.now());
}

function dateTimeText(ms) {
  return time.dateTimeText(ms);
}

function countdown(ms) {
  return time.countdownText(ms);
}

function nameOf(members, openid, meOpenid) {
  if (openid === meOpenid) return '我';
  const m = (members || []).find((x) => x.openid === openid);
  return m ? m.nickName : '玩家';
}

function memberMap(members) {
  const map = {};
  for (const m of members || []) map[m.openid] = m;
  return map;
}

/** 头像色块（无头像时按昵称取色） */
const AVATAR_COLORS = ['#1E8A63', '#3B7EA1', '#9A6B3F', '#7A5AA6', '#B0771F', '#C74848', '#2F8F8B', '#6B7C3A'];

function avatarColor(seed) {
  const s = String(seed || '');
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return AVATAR_COLORS[h % AVATAR_COLORS.length];
}

function avatarText(nickName) {
  const s = String(nickName || '微');
  return Array.from(s)[0] || '微';
}

function recordStatusText(status, revokePending) {
  return label.recordStatusMeta(status, revokePending);
}

function settleModeText(room) {
  return label.settleModeText(room);
}

function fixed(n, digits) {
  return Number(n).toFixed(digits === undefined ? 2 : digits);
}

module.exports = {
  score,
  scoreClass,
  yuan,
  price,
  amountLabel,
  timeText,
  dateTimeText,
  countdown,
  nameOf,
  memberMap,
  avatarColor,
  avatarText,
  recordStatusText,
  settleModeText,
  fixed
};
