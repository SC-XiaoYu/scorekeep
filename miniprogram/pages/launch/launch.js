'use strict';

const session = require('../../services/session');
const theme = require('../../services/theme');

Page({
  data: {
    theme: 'light',
    loading: true,
    error: '',
    code: '',
    dots: [0, 1, 2]
  },

  onLoad(query) {
    const q = query || {};
    let code = q.code || '';
    // 小程序码 scene 参数（房间号），需先解码
    if (!code && q.scene) {
      try {
        const scene = decodeURIComponent(q.scene);
        if (/^\d{6}$/.test(scene)) code = scene;
      } catch (e) {
        // ignore
      }
    }
    this.setData({ theme: theme.get(), code });
    this.offTheme = theme.onChange((t) => this.setData({ theme: t }));
    this.boot();
  },

  onUnload() {
    if (this.offTheme) this.offTheme();
  },

  async boot() {
    this.setData({ loading: true, error: '' });
    try {
      const data = await session.login(true);
      if (data.noticeRequired) {
        const code = this.data.code ? `&code=${this.data.code}` : '';
        wx.reLaunch({ url: `/pages/disclaimer/disclaimer?mode=force${code}` });
        return;
      }
      this.route();
    } catch (e) {
      this.setData({ loading: false, error: (e && e.message) || '登录失败，请检查网络' });
    }
  },

  route() {
    const code = this.data.code ? `?code=${this.data.code}` : '';
    wx.reLaunch({ url: `/pages/home/home${code}` });
  },

  retry() {
    this.boot();
  },

  openNotice() {
    wx.navigateTo({ url: '/pages/disclaimer/disclaimer?mode=read' });
  },

  onShareAppMessage() {
    return { title: '小牌本 · 简约打牌记账', path: '/pages/launch/launch' };
  }
});
