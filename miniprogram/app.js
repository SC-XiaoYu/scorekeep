/* 小牌本 · 应用入口 */
'use strict';

const theme = require('./services/theme');
const { resolveEnv, SYNC_MODE } = require('./config');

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
  },

  onShow() {
    this.globalData.theme = theme.get();
  }
});
