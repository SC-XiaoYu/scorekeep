'use strict';

const { USER_NOTICE } = require('../../utils/notice');
const session = require('../../services/session');
const theme = require('../../services/theme');
const toast = require('../../utils/toast');

Page({
  data: {
    theme: 'light',
    mode: 'force',
    notice: USER_NOTICE,
    statements: [],
    code: '',
    agreeing: false
  },

  onLoad(query) {
    const q = query || {};
    const mode = q.mode === 'read' ? 'read' : 'force';
    const statements = USER_NOTICE.statements.map((s, i) => ({
      text: s.text,
      expansions: s.expansions,
      open: i === 0
    }));
    this.setData({
      theme: theme.get(),
      mode,
      statements,
      code: q.code || ''
    });
    this.offTheme = theme.onChange((t) => this.setData({ theme: t }));
    if (mode === 'force') {
      try {
        wx.enableAlertBeforeUnload({ message: '请先阅读并同意《用户须知》' });
      } catch (e) {
        // 低版本忽略
      }
    }
  },

  onUnload() {
    if (this.offTheme) this.offTheme();
    try {
      wx.disableAlertBeforeUnload();
    } catch (e) {
      // ignore
    }
  },

  toggle(e) {
    const idx = Number(e.currentTarget.dataset.index);
    const statements = this.data.statements.map((s, i) =>
      i === idx ? Object.assign({}, s, { open: !s.open }) : s
    );
    this.setData({ statements });
  },

  async agree() {
    if (this.data.agreeing) return;
    this.setData({ agreeing: true });
    try {
      await session.agreeNotice(USER_NOTICE.version);
      try {
        wx.disableAlertBeforeUnload();
      } catch (e) {
        // ignore
      }
      const code = this.data.code ? `?code=${this.data.code}` : '';
      wx.reLaunch({ url: `/pages/home/home${code}` });
    } catch (e) {
      this.setData({ agreeing: false });
      toast.error(e);
    }
  },

  back() {
    wx.navigateBack({
      fail: () => wx.reLaunch({ url: '/pages/home/home' })
    });
  }
});
