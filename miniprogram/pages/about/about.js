'use strict';

const theme = require('../../services/theme');
const { USER_NOTICE } = require('../../utils/notice');
const { APP_VERSION } = require('../../config');

Page({
  data: {
    theme: 'light',
    version: APP_VERSION,
    statements: USER_NOTICE.statements.map((s) => s.text),
    updatedAt: USER_NOTICE.updatedAt,
    noticeVersion: USER_NOTICE.version
  },

  onLoad() {
    this.setData({ theme: theme.get() });
    this.offTheme = theme.onChange((t) => this.setData({ theme: t }));
  },

  onUnload() {
    if (this.offTheme) this.offTheme();
  },

  openNotice() {
    wx.navigateTo({ url: '/pages/disclaimer/disclaimer?mode=read' });
  },

  onBack() {
    wx.navigateBack({ fail: () => wx.reLaunch({ url: '/pages/home/home' }) });
  }
});
