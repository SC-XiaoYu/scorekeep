'use strict';

const theme = require('../../services/theme');
const confirm = require('../../utils/confirm');
const storage = require('../../utils/storage');
const prefs = require('../../utils/settings');
const toast = require('../../utils/toast');
const { APP_VERSION } = require('../../config');

const FEEDBACK_URL = 'https://github.com/SC-XiaoYu/scorekeep/issues';

function invalidTypeState() {
  const out = {};
  for (const t of prefs.INVALID_TYPES) out[t.key] = prefs.showInvalidType(t.key);
  return out;
}

Page({
  data: {
    theme: 'light',
    mode: 'system',
    confirmEnabled: true,
    clearVisible: false,
    hideInvalid: true,
    invalidTypes: {},
    hapticPending: true,
    expandDetails: false,
    feedbackUrl: FEEDBACK_URL,
    version: APP_VERSION
  },

  onLoad() {
    this.setData({
      theme: theme.get(),
      mode: theme.getMode(),
      confirmEnabled: confirm.enabled(),
      hideInvalid: prefs.hideInvalid(),
      invalidTypes: invalidTypeState(),
      hapticPending: prefs.hapticPending(),
      expandDetails: prefs.expandRecordDetails()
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

  toggleHideInvalid(e) {
    const v = !!e.detail.value;
    prefs.setHideInvalid(v);
    this.setData({ hideInvalid: v });
    toast.show(v ? '已隐藏未生效记录' : '已显示全部记录');
  },

  toggleInvalidType(e) {
    const key = e.currentTarget.dataset.key;
    const v = !!e.detail.value;
    prefs.setShowInvalidType(key, v);
    this.setData({ ['invalidTypes.' + key]: v });
  },

  toggleConfirm(e) {
    const v = !!e.detail.value;
    confirm.setEnabled(v);
    this.setData({ confirmEnabled: v });
    toast.show(v ? '二次确认已开启' : '二次确认已关闭');
  },

  toggleHapticPending(e) {
    const v = !!e.detail.value;
    prefs.setHapticPending(v);
    this.setData({ hapticPending: v });
    toast.show(v ? '待办震动提醒已开启' : '待办震动提醒已关闭');
  },

  toggleExpandDetails(e) {
    const v = !!e.detail.value;
    prefs.setExpandRecordDetails(v);
    this.setData({ expandDetails: v });
    toast.show(v ? '已默认展开来源去向' : '已默认收起来源去向');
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
    const ok = await this.askClearCache();
    if (!ok) return;
    storage.clearBusiness();
    this.setData({
      mode: theme.getMode(),
      confirmEnabled: confirm.enabled(),
      hideInvalid: prefs.hideInvalid(),
      invalidTypes: invalidTypeState(),
      hapticPending: prefs.hapticPending(),
      expandDetails: prefs.expandRecordDetails()
    });
    toast.show('缓存已清除');
  },

  askClearCache() {
    return new Promise((resolve) => {
      this._clearCacheResolve = resolve;
      this.setData({ clearVisible: true });
    });
  },

  onClearConfirm() {
    this.finishClearCache(true);
  },

  onClearCancel() {
    this.finishClearCache(false);
  },

  finishClearCache(ok) {
    const resolve = this._clearCacheResolve;
    this._clearCacheResolve = null;
    this.setData({ clearVisible: false });
    if (resolve) resolve(!!ok);
  },

  onBack() {
    wx.navigateBack({ fail: () => wx.reLaunch({ url: '/pages/home/home' }) });
  }
});
