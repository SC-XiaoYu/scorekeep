'use strict';

const api = require('../../services/api');
const theme = require('../../services/theme');
const format = require('../../utils/format');
const toast = require('../../utils/toast');

Page({
  data: {
    theme: 'light',
    list: [],
    loading: true,
    loadingMore: false,
    nextCursor: null,
    hasMore: false
  },

  onLoad() {
    this.setData({ theme: theme.get() });
    this.offTheme = theme.onChange((t) => this.setData({ theme: t }));
    this.load(true);
  },

  onUnload() {
    if (this.offTheme) this.offTheme();
  },

  onPullDownRefresh() {
    this.load(true).then(() => wx.stopPullDownRefresh());
  },

  onReachBottom() {
    this.loadMore();
  },

  async load(reset) {
    if (reset) this.setData({ loading: true });
    try {
      const data = await api.call('room.mine', { limit: 20, cursor: reset ? '' : this.data.nextCursor || '' });
      const list = (data.list || []).map((item) => this.decorate(item));
      this.setData({
        list: reset ? list : this.data.list.concat(list),
        nextCursor: data.nextCursor || null,
        hasMore: !!data.nextCursor,
        loading: false,
        loadingMore: false
      });
    } catch (e) {
      this.setData({ loading: false, loadingMore: false });
      toast.error(e);
    }
  },

  decorate(item) {
    const statusMap = { playing: '进行中', settling: '结算中', settled: '已结算' };
    return Object.assign({}, item, {
      statusText: statusMap[item.status] || item.status,
      statusTone: item.status === 'playing' ? 'brand' : item.status === 'settling' ? 'warn' : 'muted',
      modeText: item.settleMode === 'money' ? `按分换算 · ${format.price(item.unitPriceCents)} 元/分` : '只记分',
      scoreText: format.score(item.myNetScore),
      scoreClass: format.scoreClass(item.myNetScore),
      timeText: format.timeText(item.lastActivityAt || item.settledAt, Date.now()),
      othersText: (item.others || []).map((o) => o.nickName).join('、'),
      others: (item.others || []).map((o) => ({
        nickName: o.nickName,
        avatarFileID: o.avatarFileID,
        color: format.avatarColor(o.nickName),
        text: format.avatarText(o.nickName)
      }))
    });
  },

  loadMore() {
    if (!this.data.hasMore || this.data.loadingMore || this.data.loading) return;
    this.setData({ loadingMore: true });
    this.load(false);
  },

  open(e) {
    const { roomid, status } = e.currentTarget.dataset;
    if (status === 'settled') {
      wx.navigateTo({ url: `/pages/history/history?roomId=${roomid}` });
    } else {
      wx.navigateTo({ url: `/pages/room/room?roomId=${roomid}` });
    }
  },

  goHome() {
    wx.reLaunch({ url: '/pages/home/home' });
  },

  onBack() {
    wx.navigateBack({ fail: () => wx.reLaunch({ url: '/pages/home/home' }) });
  }
});
