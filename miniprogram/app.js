/* 小牌本 · 应用入口 */
'use strict';

const theme = require('./services/theme');
const { resolveEnv, SYNC_MODE } = require('./config');

/** 隐私接口首次调用前的最小授权处理（保存海报等） */
function registerPrivacyHandler() {
  if (!wx.onNeedPrivacyAuthorization) return;
  wx.onNeedPrivacyAuthorization((resolve) => {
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
