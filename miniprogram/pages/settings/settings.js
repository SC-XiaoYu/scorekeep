'use strict';

const theme = require('../../services/theme');
const confirm = require('../../utils/confirm');
const storage = require('../../utils/storage');
const toast = require('../../utils/toast');
const { APP_VERSION } = require('../../config');

const FEEDBACK_URL = 'https://github.com/SC-XiaoYu/scorekeep/issues';

Page({
  data: {
    theme: 'light',
    mode: 'system',
    confirmEnabled: true,
    feedbackUrl: FEEDBACK_URL,
    version: APP_VERSION
  },

  onLoad() {
    this.setData({
      theme: theme.get(),
      mode: theme.getMode(),
      confirmEnabled: confirm.enabled()
    });
    this.offTheme = theme.onChange((t) => this.setData({ theme: t }));
  },

  onUnload() {
    if (this.offTheme) this.offTheme();
  },

  setTheme(e) {
    const mode = e.currentTarget.dataset.mode;
    theme.setMode(mode);
    this.setData({ mode, theme: theme.get() });
    toast.show('主题已切换');
  },

  toggleConfirm(e) {
    const v = !!e.detail.value;
    confirm.setEnabled(v);
    this.setData({ confirmEnabled: v });
    toast.show(v ? '二次确认已开启' : '二次确认已关闭');
  },

  openNotice() {
    wx.navigateTo({ url: '/pages/disclaimer/disclaimer?mode=read' });
  },

  goAbout() {
    wx.navigateTo({ url: '/pages/about/about' });
  },

  copyEmail() {
    wx.setClipboardData({
      data: FEEDBACK_URL,
      success: () => toast.show('反馈地址已复制')
    });
  },

  async clearCache() {
    const ok = await confirm.confirmAlways({
      title: '清除本地缓存',
      content: '清除本地缓存？不会删除云端数据。',
      confirmText: '确认'
    });
    if (!ok) return;
    storage.clearBusiness();
    this.setData({
      mode: theme.getMode(),
      confirmEnabled: confirm.enabled()
    });
    toast.show('缓存已清除');
  },

  onBack() {
    wx.navigateBack({ fail: () => wx.reLaunch({ url: '/pages/home/home' }) });
  }
});
