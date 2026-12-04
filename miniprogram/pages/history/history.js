'use strict';

const api = require('../../services/api');
const theme = require('../../services/theme');
const format = require('../../utils/format');
const toast = require('../../utils/toast');
const money = require('../../core/money');

Page({
  data: {
    theme: 'light',
    mode: 'detail',
    loading: true,
    available: false,
    summary: null,
    roomCode: '',
    settledAtText: '',
    modeText: '',
    totalText: '',
    players: [],
    records: [],
    batches: [],
    report: null,
    reportPlayers: [],
    reportTotalsText: '',
    posterVisible: false,
    posterData: null,
    posterAnonymous: false,
    roomId: ''
  },

  onLoad(query) {
    const q = query || {};
    this.setData({ theme: theme.get() });
    this.offTheme = theme.onChange((t) => this.setData({ theme: t }));
    if (q.t) {
      this.setData({ mode: 'report' });
      this.loadReport(q.t);
    } else {
      this.setData({ roomId: q.roomId || '', settlementId: q.settlementId || '' });
      this.loadDetail();
    }
  },

  onUnload() {
    if (this.offTheme) this.offTheme();
  },

  async loadDetail() {
    try {
      const data = await api.call('history.detail', {
        roomId: this.data.roomId,
        settlementId: this.data.settlementId
      });
      if (!data.available) {
        this.setData({
          loading: false,
          available: false,
          summary: data.summary,
          roomCode: data.summary.roomCode,
          settledAtText: format.dateTimeText(data.summary.settledAt),
          totalText: format.score(data.summary.myNetScore) + ' 分'
        });
        return;
      }
      const snap = data.snapshot;
      const nameMap = {};
      for (const p of snap.participants || []) nameMap[p.openid] = p.nickName;
      const nameOf = (oid) => nameMap[oid] || '玩家';
      const players = (snap.participants || [])
        .slice()
        .sort((a, b) => b.netScore - a.netScore)
        .map((p) => {
          const cents = p.amountCents;
          return Object.assign({}, p, {
            scoreText: format.score(p.netScore),
            scoreClass: format.scoreClass(p.netScore),
            avatarColor: format.avatarColor(p.openid || p.nickName),
            avatarText: format.avatarText(p.nickName),
            isMe: p.openid === data.myOpenid,
            isMvp: (snap.mvpOpenids || []).indexOf(p.openid) >= 0,
            amountText:
              snap.settleMode === 'money'
                ? cents > 0
                  ? `${format.yuan(cents)} 元 · 应收`
                  : cents < 0
                    ? `${format.yuan(-cents)} 元 · 应付`
                    : '0 元'
                : ''
          });
        });

      const records = (snap.records || [])
        .filter((r) => r.type === 'pay' || r.type === 'charge')
        .map((r) => ({
        id: r.id || r._id,
        mainText: this.recordText(r, nameOf),
        timeText: format.timeText(r.at, Date.now()),
        statusText: this.statusText(r.status),
        strike: ['rejected', 'cancelled', 'revoked', 'unbalanced_cancelled'].indexOf(r.status) >= 0,
        tone: r.status === 'unbalanced_cancelled' ? 'danger' : r.status === 'effective' ? 'muted' : 'warn'
      }));

      const batches = (snap.batches || []).map((b) => ({
        batchId: b.batchId,
        title: b.status === 'balanced' ? '本次对账 · 账平' : '本次对账 · 账不平已撤销',
        creditTotal: b.creditTotal,
        debitTotal: b.debitTotal,
        entries: (b.entries || []).map((e) => ({
          name: nameOf(e.openid),
          directionText: e.direction === 'credit' ? '应收' : '应付',
          amount: e.amount
        })),
        matchings: (b.matchings || []).map((m) => ({
          from: nameOf(m.fromOpenid),
          to: nameOf(m.toOpenid),
          amount: m.amount
        }))
      }));

      const totalsText =
        snap.settleMode === 'money'
          ? `应收合计 ${format.yuan(snap.totals.creditCents)} 元 = 应付合计 ${format.yuan(snap.totals.debitCents)} 元`
          : '净分合计 0';

      this.setData({
        loading: false,
        available: true,
        roomCode: snap.roomCode,
        settledAtText: format.dateTimeText(snap.settledAt),
        modeText:
          snap.settleMode === 'money' ? `按分换算 · 每分 ${format.price(snap.unitPriceCents)} 元` : '只记分',
        totalText: totalsText,
        players,
        records,
        batches,
        shareTokens: data.shareTokens || null
      });
    } catch (e) {
      this.setData({ loading: false });
      toast.error(e);
    }
  },

  async loadReport(token) {
    try {
      const data = await api.call('history.share', { token });
      const report = data.report;
      const players = (report.players || []).map((p) => ({
        label: p.label,
        netScore: p.netScore,
        scoreText: format.score(p.netScore),
        scoreClass: format.scoreClass(p.netScore),
        isMvp: p.isMvp,
        amountText:
          report.settleMode === 'money'
            ? p.amountCents > 0
              ? `${format.yuan(p.amountCents)} 元 · 应收`
              : p.amountCents < 0
                ? `${format.yuan(-p.amountCents)} 元 · 应付`
                : '0 元'
            : ''
      }));
      this.setData({
        loading: false,
        available: true,
        mode: 'report',
        report,
        reportPlayers: players,
        roomCode: report.roomCode,
        settledAtText: format.dateTimeText(report.settledAt),
        modeText:
          report.settleMode === 'money' ? `按分换算 · 每分 ${format.price(report.unitPriceCents)} 元` : '只记分',
        reportTotalsText:
          report.settleMode === 'money'
            ? `应收合计 ${format.yuan(report.totals.creditCents)} 元 = 应付合计 ${format.yuan(report.totals.debitCents)} 元`
            : '净分合计 0'
      });
    } catch (e) {
      this.setData({ loading: false, available: false });
      toast.show('报表已失效');
    }
  },

  recordText(r, nameOf) {
    if (r.type === 'pay') return `${nameOf(r.from)} 付 ${nameOf(r.to)} ${r.amount} 分`;
    if (r.type === 'charge') return `${nameOf(r.to)} 收 ${nameOf(r.from)} ${r.amount} 分`;
    const who = nameOf(r.creator || r.from || r.to);
    return `${who} ${r.direction === 'credit' ? '应收' : '应付'} ${r.amount} 分`;
  },

  statusText(status) {
    const map = {
      effective: '已生效',
      pending_confirm: '待确认',
      rejected: '已拒绝',
      cancelled: '已取消',
      unbalanced_cancelled: '账不平已撤销',
      revoked: '已撤回'
    };
    return map[status] || status;
  },

  async openPoster() {
    if (!this.data.roomId) return;
    try {
      const data = await api.call('history.poster', { roomId: this.data.roomId, anonymous: !!this.data.posterAnonymous });
      this.setData({ posterVisible: true, posterData: data });
    } catch (e) {
      toast.error(e);
    }
  },

  closePoster() {
    this.setData({ posterVisible: false });
  },

  togglePosterAnonymous(e) {
    this.setData({ posterAnonymous: !!e.detail.value });
  },

  onPosterSaved() {
    toast.show('海报已保存');
  },

  onPosterFailed(e) {
    toast.show((e.detail && e.detail.message) || '海报生成失败，请重试');
  },

  goHome() {
    wx.reLaunch({ url: '/pages/home/home' });
  },

  onBack() {
    wx.navigateBack({ fail: () => wx.reLaunch({ url: '/pages/home/home' }) });
  }
});
