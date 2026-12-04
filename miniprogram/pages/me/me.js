'use strict';

const api = require('../../services/api');
const session = require('../../services/session');
const theme = require('../../services/theme');
const format = require('../../utils/format');
const toast = require('../../utils/toast');

Page({
  data: {
    theme: 'light',
    user: { nickName: '微信用户', avatarFileID: null },
    avatarColor: '#1E8A63',
    avatarText: '微',
    roomCount: 0,
    monthScoreText: '0',
    monthScoreClass: 'zero',
    monthRooms: 0,
    month: '',
    loading: true
  },

  onLoad() {
    this.setData({ theme: theme.get() });
    this.offTheme = theme.onChange((t) => this.setData({ theme: t }));
    this.load();
  },

  onShow() {
    this.syncUser();
  },

  onUnload() {
    if (this.offTheme) this.offTheme();
  },

  syncUser() {
    const u = session.user();
    if (!u) return;
    this.setData({
      user: u,
      avatarColor: format.avatarColor(u.openid || u.nickName),
      avatarText: format.avatarText(u.nickName)
    });
  },

  async load() {
    this.syncUser();
    try {
      const data = await api.call('me.get', {});
      const summary = data.statsSummary || {};
      const score = Number(summary.monthScore) || 0;
      this.setData({
        user: data.user,
        avatarColor: format.avatarColor(data.user.openid || data.user.nickName),
        avatarText: format.avatarText(data.user.nickName),
        roomCount: data.roomCount || 0,
        monthScoreText: score > 0 ? '+' + score : String(score),
        monthScoreClass: format.scoreClass(score),
        monthRooms: summary.monthRooms || 0,
        month: summary.month || '',
        loading: false
      });
    } catch (e) {
      this.setData({ loading: false });
      toast.error(e);
    }
  },

  editProfile() {
    wx.navigateTo({ url: '/pages/profile/profile' });
  },
  goRooms() {
    wx.navigateTo({ url: '/pages/rooms/rooms' });
  },
  goStats() {
    wx.navigateTo({ url: '/pages/stats/stats' });
  },
  goSettings() {
    wx.navigateTo({ url: '/pages/settings/settings' });
  },
  goAbout() {
    wx.navigateTo({ url: '/pages/about/about' });
  },
  onBack() {
    wx.navigateBack({ fail: () => wx.reLaunch({ url: '/pages/home/home' }) });
  }
});
