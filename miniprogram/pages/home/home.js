'use strict';

const api = require('../../services/api');
const session = require('../../services/session');
const theme = require('../../services/theme');
const toast = require('../../utils/toast');
const format = require('../../utils/format');
const money = require('../../core/money');

function displayName(name) {
  const arr = Array.from(String(name || '微信用户'));
  return arr.length > 8 ? arr.slice(0, 8).join('') + '…' : arr.join('');
}

Page({
  data: {
    theme: 'light',
    user: { nickName: '微信用户', avatarFileID: null },
    avatarColor: '#1E8A63',
    avatarText: '微',
    displayNick: '微信用户',
    statusBarHeight: 20,
    activeRooms: [],
    joinCode: '',
    joinFocus: false,
    canJoin: false,
    joining: false,
    createVisible: false,
    settleMode: '',
    priceText: '',
    canCreate: false,
    creating: false
  },

  onLoad(query) {
    const q = query || {};
    let statusBarHeight = 20;
    try {
      const info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
      statusBarHeight = info.statusBarHeight || 20;
    } catch (e) {
      statusBarHeight = 20;
    }
    this.setData({ theme: theme.get(), statusBarHeight });
    this.offTheme = theme.onChange((t) => this.setData({ theme: t }));
    this.syncUser();
    if (!session.user()) {
      session
        .login()
        .then(() => {
          this.syncUser();
          this.loadActiveRooms();
        })
        .catch(() => toast.show('登录失败，请重新进入'));
    }
    if (q.code) this.joinByCode(q.code);
    this.loadActiveRooms();
  },

  onShow() {
    this.syncUser();
    this.setData({ theme: theme.get() });
    this.loadActiveRooms();
  },

  async loadActiveRooms() {
    if (!session.user() || this._loadingRooms) return;
    this._loadingRooms = true;
    try {
      const data = await api.call('room.mine', { limit: 20 });
      const list = (data.list || [])
        .filter((r) => (r.status === 'playing' || r.status === 'settling') && r.memberState !== 'left')
        .slice(0, 3)
        .map((r) => Object.assign({}, r, { statusText: r.status === 'settling' ? '结算中' : '进行中' }));
      this.setData({ activeRooms: list });
    } catch (e) {
      // 首页不因房间列表失败阻塞
    } finally {
      this._loadingRooms = false;
    }
  },

  goRoom(e) {
    const roomId = e.currentTarget.dataset.roomid;
    if (roomId) wx.navigateTo({ url: `/pages/room/room?roomId=${roomId}` });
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
      avatarText: format.avatarText(u.nickName),
      displayNick: displayName(u.nickName)
    });
  },

  onCodeFocus() {
    this.setData({ joinFocus: true });
  },

  onCodeBlur() {
    this.setData({ joinFocus: false });
  },

  onCodeInput(e) {
    const v = String(e.detail.value || '')
      .replace(/\D+/g, '')
      .slice(0, 6);
    this.setData({ joinCode: v, canJoin: v.length === 6 });
  },

  async join() {
    if (this.data.joining) return;
    if (this.data.joinCode.length !== 6) {
      toast.show('请输入 6 位房间号');
      return;
    }
    this.setData({ joining: true });
    try {
      const data = await api.call('room.join', { code: this.data.joinCode, source: 'code' });
      wx.navigateTo({ url: `/pages/room/room?roomId=${data.roomId}` });
    } catch (e) {
      toast.error(e);
    } finally {
      this.setData({ joining: false });
    }
  },

  async joinByCode(code) {
    const c = String(code).replace(/\D+/g, '').slice(0, 6);
    if (c.length !== 6) {
      toast.show('房间链接无效');
      return;
    }
    this.setData({ joinCode: c, canJoin: true });
    try {
      const data = await api.call('room.join', { code: c, source: 'share' });
      wx.navigateTo({ url: `/pages/room/room?roomId=${data.roomId}` });
    } catch (e) {
      toast.error(e);
    }
  },

  scan() {
    wx.scanCode({
      scanType: ['qrCode'],
      success: (res) => {
        const code = this.extractCode(res);
        if (code) this.joinByCode(code);
        else toast.show('无法识别二维码');
      },
      fail: () => toast.show('无法识别二维码')
    });
  },

  extractCode(res) {
    const text = `${(res && res.result) || ''} ${(res && res.path) || ''}`;
    const m = text.match(/(?:code=)?(\d{6})/);
    return m ? m[1] : '';
  },

  openCreate() {
    this.setData({ createVisible: true, settleMode: '', priceText: '', canCreate: false });
  },

  closeCreate() {
    if (this.data.creating) return;
    this.setData({ createVisible: false });
  },

  pickMode(e) {
    const mode = e.currentTarget.dataset.mode;
    this.setData({ settleMode: mode }, () => this.refreshCanCreate());
  },

  onPriceInput(e) {
    const v = String(e.detail.value || '').replace(/[^\d.]/g, '');
    this.setData({ priceText: v }, () => this.refreshCanCreate());
  },

  refreshCanCreate() {
    const { settleMode, priceText } = this.data;
    let ok = false;
    if (settleMode === 'score') ok = true;
    else if (settleMode === 'money') {
      const parsed = money.parsePriceToCents(priceText);
      ok = parsed.ok;
    }
    this.setData({ canCreate: ok });
  },

  async create() {
    if (this.data.creating) return;
    const { settleMode, priceText } = this.data;
    if (!settleMode) {
      toast.show('请选择结算方式');
      return;
    }
    let unitPriceCents = null;
    if (settleMode === 'money') {
      const parsed = money.parsePriceToCents(priceText);
      if (!parsed.ok) {
        toast.show(parsed.code === 'ERR_PRICE_REQUIRED' ? '请输入每分对应金额' : '金额格式不正确');
        return;
      }
      unitPriceCents = parsed.cents;
    }
    this.setData({ creating: true });
    try {
      const data = await api.call('room.create', { settleMode, unitPriceCents });
      this.setData({ createVisible: false, creating: false });
      wx.navigateTo({ url: `/pages/room/room?roomId=${data.roomId}` });
    } catch (e) {
      this.setData({ creating: false });
      toast.error(e);
    }
  },

  goMe() {
    wx.navigateTo({ url: '/pages/me/me' });
  },

  openNotice() {
    wx.navigateTo({ url: '/pages/disclaimer/disclaimer?mode=read' });
  },

  onShareAppMessage() {
    return { title: '小牌本 · 简约打牌记账', path: '/pages/launch/launch' };
  }
});
