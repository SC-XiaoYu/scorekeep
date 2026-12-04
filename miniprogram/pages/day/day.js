'use strict';

const api = require('../../services/api');
const theme = require('../../services/theme');
const format = require('../../utils/format');
const toast = require('../../utils/toast');

Page({
  data: {
    theme: 'light',
    date: '',
    title: '',
    totalScore: 0,
    totalScoreText: '0',
    totalScoreClass: 'zero',
    list: [],
    loading: true
  },

  onLoad(query) {
    const date = (query && query.date) || '';
    this.setData({ theme: theme.get(), date });
    this.offTheme = theme.onChange((t) => this.setData({ theme: t }));
    if (date) this.load();
  },

  onUnload() {
    if (this.offTheme) this.offTheme();
  },

  async load() {
    try {
      const data = await api.call('stats.day', { date: this.data.date });
      const list = (data.rooms || []).map((r) => ({
        roomId: r.roomId,
        roomCode: r.roomCode,
        settledAt: r.settledAt,
        netScore: r.netScore,
        scoreText: format.score(r.netScore),
        scoreClass: format.scoreClass(r.netScore),
        playerCount: r.playerCount,
        modeText: r.settleMode === 'money' ? `按分换算 · ${format.price(r.unitPriceCents)} 元/分` : '只记分',
        detailAvailable: r.detailAvailable,
        timeText: format.timeText(r.settledAt, Date.now())
      }));
      const total = Number(data.totalScore) || 0;
      const parts = this.data.date.split('-');
      this.setData({
        list,
        totalScore: total,
        totalScoreText: total > 0 ? '+' + total : String(total),
        totalScoreClass: format.scoreClass(total),
        title: `${Number(parts[1])} 月 ${Number(parts[2])} 日 · ${total > 0 ? '+' + total : total} 分 · ${list.length} 场`,
        loading: false
      });
    } catch (e) {
      this.setData({ loading: false });
      toast.error(e);
    }
  },

  open(e) {
    const { roomid } = e.currentTarget.dataset;
    wx.navigateTo({ url: `/pages/history/history?roomId=${roomid}` });
  },

  onBack() {
    wx.navigateBack({ fail: () => wx.reLaunch({ url: '/pages/home/home' }) });
  }
});
