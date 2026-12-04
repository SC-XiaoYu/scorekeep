/* AUTO-GENERATED from packages/core/src/time.js — DO NOT EDIT */
/* 时间工具：固定 Asia/Shanghai（无夏令时）+ 可注入时钟（测试用，开发文档 10.6） */
'use strict';

const { TZ_OFFSET_MS, ONLINE_TTL_MS } = require('./constants');

let _now = () => Date.now();

/** 仅测试使用；生产禁止调用 */
function setClock(fn) {
  _now = typeof fn === 'function' ? fn : () => Date.now();
}
function now() {
  return _now();
}

function pad(n) {
  return n < 10 ? '0' + n : String(n);
}

/** 毫秒 → 上海时区 YYYY-MM-DD */
function shanghaiDate(ms) {
  const d = new Date(Number(ms) + TZ_OFFSET_MS);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

/** 毫秒 → 上海时区的年月日时分对象 */
function shanghaiParts(ms) {
  const d = new Date(Number(ms) + TZ_OFFSET_MS);
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
    second: d.getUTCSeconds()
  };
}

/** 毫秒 → HH:mm（跨日由调用方补 MM-DD） */
function hhmm(ms) {
  const p = shanghaiParts(ms);
  return `${pad(p.hour)}:${pad(p.minute)}`;
}

/** 是否与参考时间同一天（上海） */
function isSameDay(a, b) {
  return shanghaiDate(a) === shanghaiDate(b);
}

/** 记录时间展示：当日 HH:mm，跨日 MM-DD HH:mm */
function recordTimeText(ms, baseMs) {
  const p = shanghaiParts(ms);
  if (isSameDay(ms, baseMs)) return hhmm(ms);
  return `${pad(p.month)}-${pad(p.day)} ${pad(p.hour)}:${pad(p.minute)}`;
}

/** 完整时间：YYYY-MM-DD HH:mm */
function dateTimeText(ms) {
  const p = shanghaiParts(ms);
  return `${p.year}-${pad(p.month)}-${pad(p.day)} ${pad(p.hour)}:${pad(p.minute)}`;
}

/** 在线判定：page='room' 且心跳 ≤ 90s（D-04） */
function isOnline(presence, at, ttl = ONLINE_TTL_MS) {
  if (!presence || presence.page !== 'room') return false;
  const last = Number(presence.at) || 0;
  return at - last <= ttl;
}

/** 倒计时剩余毫秒（基于服务端 deadline 与客户端时钟偏移） */
function remainMs(deadlineAt, clockOffset = 0, at = Date.now()) {
  return Math.max(0, Number(deadlineAt || 0) - (at + clockOffset));
}

/** 倒计时文案 mm:ss（最长 99:59） */
function countdownText(ms) {
  const total = Math.max(0, Math.ceil(Number(ms || 0) / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${pad(Math.min(m, 99))}:${pad(s)}`;
}

/** 月份字符串 YYYY-MM */
function currentMonth(ms) {
  const p = shanghaiParts(ms);
  return `${p.year}-${pad(p.month)}`;
}

/** 月份区间 [YYYY-MM-01, YYYY-MM-31]，用于前缀查询 */
function monthRange(month) {
  const [y, m] = String(month).split('-').map(Number);
  const start = `${y}-${pad(m)}-01`;
  const end = `${y}-${pad(m)}-31`;
  return { start, end };
}

/** 月份 + 增量 → YYYY-MM */
function shiftMonth(month, delta) {
  const [y, m] = String(month).split('-').map(Number);
  const total = y * 12 + (m - 1) + delta;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  return `${ny}-${pad(nm)}`;
}

/** 该月天数 */
function daysInMonth(month) {
  const [y, m] = String(month).split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** 该月 1 号是周几（1=周一 ... 7=周日） */
function firstWeekday(month) {
  const [y, m] = String(month).split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
  return d === 0 ? 7 : d;
}

/** 日期字符串 + 天数偏移 → YYYY-MM-DD（仅作展示辅助，不参与归属判定） */
function shiftDate(date, delta) {
  const [y, m, d] = String(date).split('-').map(Number);
  const t = Date.UTC(y, m - 1, d) + delta * 86400000;
  return shanghaiDate(t - TZ_OFFSET_MS);
}

module.exports = {
  setClock,
  now,
  pad,
  shanghaiDate,
  shanghaiParts,
  hhmm,
  isSameDay,
  recordTimeText,
  dateTimeText,
  isOnline,
  remainMs,
  countdownText,
  currentMonth,
  monthRange,
  shiftMonth,
  daysInMonth,
  firstWeekday,
  shiftDate
};
