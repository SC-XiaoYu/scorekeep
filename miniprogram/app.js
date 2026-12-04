/* 小牌本 · 应用入口 */
'use strict';

const theme = require('./services/theme');
const { resolveEnv, SYNC_MODE } = require('./config');

/** 隐私接口首次调用前：优先展示页面内的同意弹窗 */
function registerPrivacyHandler() {
  if (!wx.onNeedPrivacyAuthorization) return;
  wx.onNeedPrivacyAuthorization((resolve) => {
    try {
      const pages = getCurrentPages();
      const page = pages[pages.length - 1];
      const popup = page && page.selectComponent ? page.selectComponent('#privacy-popup') : null;
      if (popup && popup.open) {
        popup.open(resolve);
        return;
      }
    } catch (e) {
      // 回退到系统弹窗
    }
    wx.showModal({
      title: '隐私保护指引',
      content: '保存海报到相册需要你同意《隐私保护指引》。',
      confirmText: '同意',
      cancelText: '拒绝',
      success: (res) => resolve({ event: res.confirm ? 'agree' : 'disagree', buttonId: 'privacy-agree' }),
      fail: () => resolve({ event: 'disagree', buttonId: 'privacy-agree' })
    });
  });
}

App({
  globalData: {
    theme: 'light',
    user: null,
    noticeRequired: true,
    clockOffset: 0,
    syncMode: SYNC_MODE,
    launchQuery: {},
    currentRoomId: null
  },

  onLaunch(options) {
    this.globalData.launchQuery = (options && options.query) || {};
    if (!wx.cloud) {
      console.error('请使用 2.30.0 或以上的基础库以使用云能力');
      return;
    }
    const env = resolveEnv();
    wx.cloud.init(env ? { env, traceUser: true } : { traceUser: true });
    theme.init();
    this.globalData.theme = theme.get();
    registerPrivacyHandler();
  },

  onShow() {
    this.globalData.theme = theme.get();
  }
});
