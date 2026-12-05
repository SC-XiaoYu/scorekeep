'use strict';

const storage = require('./storage');

const HIDE_INVALID = 'hide_invalid';
const SHOW_TYPES = 'show_invalid_types';
// S5：待办震动提醒（默认开）/ 记录「来源去向」默认展开（默认关 = 严格等价旧行为）
const HAPTIC_PENDING = 'haptic_pending';
const RECORD_EXPAND_ALL = 'record_expand_all';

const INVALID_TYPES = [
  { key: 'charge_invalid', label: '指定收款被拒/取消' },
  { key: 'revoked', label: '已撤回' },
  { key: 'unbalanced', label: '对账账不平撤销' },
  { key: 'other', label: '其他失效' }
];

function hideInvalid() {
  return storage.get(HIDE_INVALID, true) === true;
}

function setHideInvalid(value) {
  storage.set(HIDE_INVALID, !!value);
}

function showInvalidTypes() {
  const v = storage.get(SHOW_TYPES, []);
  return Array.isArray(v) ? v : [];
}

function showInvalidType(key) {
  return showInvalidTypes().indexOf(key) >= 0;
}

function setShowInvalidType(key, value) {
  const list = showInvalidTypes().filter((x) => x !== key);
  if (value) list.push(key);
  storage.set(SHOW_TYPES, list);
}

function hapticPending() {
  return storage.get(HAPTIC_PENDING, true) === true;
}

function setHapticPending(value) {
  storage.set(HAPTIC_PENDING, !!value);
}

function expandRecordDetails() {
  return storage.get(RECORD_EXPAND_ALL, false) === true;
}

function setExpandRecordDetails(value) {
  storage.set(RECORD_EXPAND_ALL, !!value);
}

module.exports = {
  HIDE_INVALID,
  SHOW_TYPES,
  HAPTIC_PENDING,
  RECORD_EXPAND_ALL,
  INVALID_TYPES,
  hideInvalid,
  setHideInvalid,
  showInvalidTypes,
  showInvalidType,
  setShowInvalidType,
  hapticPending,
  setHapticPending,
  expandRecordDetails,
  setExpandRecordDetails
};
