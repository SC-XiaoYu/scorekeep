'use strict';

const api = require('../../services/api');
const theme = require('../../services/theme');
const time = require('../../core/time');
const format = require('../../utils/format');
const toast = require('../../utils/toast');

Page({
  data: {
    theme: 'light',
    month: '',
    days: [],
    totalScore: 0,
    totalRooms: 0,
    loading: true,
    currentMonth: ''
  },

  onLoad() {
    const month = time.currentMonth(Date.now());
    this.setData({ theme: theme.get(), month, currentMonth: month });
    this.offTheme = theme.onChange((t) => this.setData({ theme: t }));
    this.load();
  },

  onUnload() {
    if (this.offTheme) this.offTheme();
  },

  async load() {
    this.setData({ loading: true });
    try {
      const data = await api.call('stats.month', { month: this.data.month });
      this.setData({
        days: data.days || [],
        totalScore: data.totalScore || 0,
        totalRooms: data.totalRooms || 0,
        loading: false
      });
    } catch (e) {
      this.setData({ loading: false });
      toast.error(e);
    }
  },

  onMonthChange(e) {
    const delta = Number(e.detail.delta);
    const next = time.shiftMonth(this.data.month, delta);
    if (next > this.data.currentMonth) {
      toast.show('未来月份暂无记录');
      return;
    }
    this.setData({ month: next }, () => this.load());
  },

  onDayTap(e) {
    const { date, hasData } = e.detail;
    if (!hasData) {
      toast.show('当日无结算记录');
      return;
    }
    wx.navigateTo({ url: `/pages/day/day?date=${date}` });
  },

  onBack() {
    wx.navigateBack({ fail: () => wx.reLaunch({ url: '/pages/home/home' }) });
  }
});
