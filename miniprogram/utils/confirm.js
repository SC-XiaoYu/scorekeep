/* 二次确认开关：只影响「本人发起记账」的确认弹窗（PRD 4.14.3 / 开发文档 7.12） */
'use strict';

const storage = require('./storage');

const KEY = 'confirm_submit';

function enabled() {
  const v = storage.get(KEY, true);
  return v !== false;
}

function setEnabled(v) {
  storage.set(KEY, !!v);
  return enabled();
}

/**
 * 记账提交前的本人二次确认（受开关控制）
 * @returns {Promise<boolean>}
 */
function confirmSubmit(title, content) {
  if (!enabled()) return Promise.resolve(true);
  return new Promise((resolve) => {
    wx.showModal({
      title: title || '确认提交',
      content: content || '',
      confirmText: '确认',
      cancelText: '取消',
      confirmColor: '#1E8A63',
      success: (res) => resolve(!!res.confirm),
      fail: () => resolve(false)
    });
  });
}

/** 不受开关影响的确认（离开/解散/清除缓存等） */
function confirmAlways(opts) {
  const o = opts || {};
  return new Promise((resolve) => {
    wx.showModal({
      title: o.title || '提示',
      content: o.content || '',
      confirmText: o.confirmText || '确认',
      cancelText: o.cancelText || '取消',
      confirmColor: o.danger ? '#C74848' : '#1E8A63',
      showCancel: o.showCancel !== false,
      success: (res) => resolve(!!res.confirm),
      fail: () => resolve(false)
    });
  });
}

module.exports = { enabled, setEnabled, confirmSubmit, confirmAlways, KEY };
