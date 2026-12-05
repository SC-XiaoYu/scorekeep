/* 本地缓存：统一命名空间；清缓存保留主题与二次确认（PRD 4.14.4） */
'use strict';

const PREFIX = 'xpb:';
const KEEP_ON_CLEAR = [
  'theme_mode',
  'confirm_submit',
  'hide_invalid',
  'show_invalid_types',
  'haptic_pending',
  'record_expand_all'
];

function key(name) {
  return PREFIX + name;
}

function get(name, fallback) {
  try {
    const v = wx.getStorageSync(key(name));
    return v === '' || v === null || v === undefined ? fallback : v;
  } catch (e) {
    return fallback;
  }
}

function set(name, value) {
  try {
    wx.setStorageSync(key(name), value);
  } catch (e) {
    // 存储失败不阻断业务
  }
}

function remove(name) {
  try {
    wx.removeStorageSync(key(name));
  } catch (e) {
    // ignore
  }
}

/** 清除业务缓存：保留设置项；不触碰云端数据 */
function clearBusiness() {
  try {
    const info = wx.getStorageInfoSync();
    for (const k of info.keys || []) {
      if (k.indexOf(PREFIX) !== 0) continue;
      const name = k.slice(PREFIX.length);
      if (KEEP_ON_CLEAR.indexOf(name) >= 0) continue;
      wx.removeStorageSync(k);
    }
  } catch (e) {
    // ignore
  }
}

module.exports = { get, set, remove, clearBusiness, KEEP_ON_CLEAR };
