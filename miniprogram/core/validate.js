/* AUTO-GENERATED from packages/core/src/validate.js — DO NOT EDIT */
/* 输入校验（PRD 7.3 / L1-12~14）
 * 全部返回 boolean 或 {ok, ...}，错误码与云函数一致。
 */
'use strict';

const C = require('./constants');

/** 正整数积分：1..MAX_AMOUNT */
function isValidAmount(v) {
  if (typeof v !== 'number') return false;
  if (!Number.isInteger(v)) return false;
  return v >= 1 && v <= C.MAX_AMOUNT;
}

/** 校验积分，返回错误码或 null */
function amountError(v) {
  if (v === 0 || v === null || v === undefined || v === '' || Number.isNaN(Number(v))) {
    return 'ERR_AMOUNT_REQUIRED';
  }
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1) return 'ERR_AMOUNT_REQUIRED';
  if (v > C.MAX_AMOUNT) return 'ERR_AMOUNT_RANGE';
  return null;
}

/** 6 位房间号 */
function isValidCode(code) {
  return typeof code === 'string' && /^\d{6}$/.test(code);
}

/** 单价（整数分） */
function isValidUnitPriceCents(v) {
  return Number.isInteger(v) && v >= C.MIN_UNIT_PRICE_CENTS && v <= C.MAX_PRICE_CENTS;
}

/** 昵称：trim 后 1~16 个 Unicode 码点，不含控制字符 */
function normalizeNickName(raw) {
  return typeof raw === 'string' ? raw.trim() : '';
}

function nickLength(s) {
  // 使用 Array.from 按码点计数（emoji 算 1 个）
  return Array.from(s || '').length;
}

function nickNameError(raw) {
  const s = normalizeNickName(raw);
  if (!s) return 'ERR_PROFILE_NICK_EMPTY';
  if (nickLength(s) > 16) return 'ERR_PROFILE_NICK_LONG';
  // 允许中英文、数字、下划线、连字符、间隔号、空格；禁止控制字符与常见注入符号
  if (!/^[\u4e00-\u9fa5A-Za-z0-9_\-·\s]+$/.test(s)) return 'ERR_PROFILE_NICK_INVALID';
  return null;
}

/** 结算方式 */
function isValidSettleMode(mode) {
  return mode === C.SETTLE_MODE.SCORE || mode === C.SETTLE_MODE.MONEY;
}

/** 记录方向 */
function isValidDirection(d) {
  return d === C.DIRECTION.CREDIT || d === C.DIRECTION.DEBIT;
}

/** 简单敏感词表（≥30 条，覆盖违法/色情/辱骂/导流四类；双端共用） */
const SENSITIVE_WORDS = [
  // 违法
  '博彩', '赌场', '赌资', '下注', '押注', '开盘', '洗钱', '代开', '发票',
  // 色情
  '色情', '约炮', '裸聊', '黄片', '一夜情', '成人片',
  // 辱骂
  '傻逼', '操你', '草泥马', '贱人', '婊子', '去死吧', '狗东西', '杂种',
  // 导流 / 广告
  '加微信', '加V', '加v', 'QQ群', '私聊', '代理', '返利', '刷单', '兼职日结',
  '扫码领', '点击链接', '下载APP', '公众号'
];

/** 昵称内容安全（本地降级方案；服务端优先 msgSecCheck） */
function containsSensitive(raw) {
  const s = String(raw || '').toLowerCase();
  return SENSITIVE_WORDS.some((w) => s.includes(w.toLowerCase()));
}

/** 房间号/日期等纯数字串 */
function digitsOnly(raw) {
  return String(raw || '').replace(/\D+/g, '').slice(0, 6);
}

/** 金额输入（积分）：字符串 → 整数，非法返回 null */
function parseAmountInput(raw) {
  const s = String(raw === null || raw === undefined ? '' : raw).trim();
  if (!/^\d{1,6}$/.test(s)) return null;
  const n = Number(s);
  if (!Number.isInteger(n) || n < 1 || n > C.MAX_AMOUNT) return null;
  return n;
}

module.exports = {
  isValidAmount,
  amountError,
  isValidCode,
  isValidUnitPriceCents,
  normalizeNickName,
  nickLength,
  nickNameError,
  isValidSettleMode,
  isValidDirection,
  SENSITIVE_WORDS,
  containsSensitive,
  digitsOnly,
  parseAmountInput
};
