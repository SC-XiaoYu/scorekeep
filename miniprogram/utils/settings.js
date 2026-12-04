'use strict';

const storage = require('./storage');

const HIDE_INVALID = 'hide_invalid';
const SHOW_TYPES = 'show_invalid_types';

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

module.exports = {
  HIDE_INVALID,
  SHOW_TYPES,
  INVALID_TYPES,
  hideInvalid,
  setHideInvalid,
  showInvalidTypes,
  showInvalidType,
  setShowInvalidType
};
