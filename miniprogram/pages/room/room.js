/* 房间内页：房号卡 / 玩家 / 对账窗口 / 记录 / 记账 / 撤回 / 结算 / 解散 */
'use strict';

const api = require('../../services/api');
const store = require('../../services/room-store');
const theme = require('../../services/theme');
const presence = require('../../services/presence');
const toast = require('../../utils/toast');
const format = require('../../utils/format');
const time = require('../../core/time');
const money = require('../../core/money');
const label = require('../../core/label');
const revokeCore = require('../../core/revoke');
const prefs = require('../../utils/settings');
const haptics = require('../../utils/haptics');

const MAX_AMOUNT = 999999;
// 重进自愈节流（T56）：自动尝试最多 2 次（onLoad 首发算 1 次，onShow 最多再 1 次），
// 相邻两次自动尝试间隔 ≥10s；发起后 3s 未成功（请求悬挂/网络慢）→ 弹手动重试窗。
const REJOIN_MAX_AUTO = 2;
const REJOIN_MIN_GAP_MS = 10000;
const REJOIN_TIMEOUT_MS = 3000;

Page({
  data: {
    theme: 'light',
    roomId: '',
    phase: 'loading',
    conn: 'on',
    netTip: '',
    room: null,
    me: null,
    members: [],
    groups: [],
    total: 0,
    permissions: {},
    statusTags: [],
    settleModeText: '',
    pendingText: [],
    activeBatch: null,
    batchRemainsText: '00:30',
    batchUrgent: false,
    batchIsInitiator: false,
    batchMyState: '',
    latestUnit: null,
    onlyMine: false,
    hasMore: false,
    targets: [],
    // 记账
    recordVisible: false,
    recordQuick: false,
    recordQuickTarget: '',
    recordQuickName: '',
    recordQuickAvatarColor: '#1E8A63',
    recordQuickAvatarText: '玩',
    recordQuickAvatarFileID: '',
    recordFocus: false,
    recordMode: 'pay',
    recordTarget: '',
    recordAmount: 0,
    recordDirection: 'credit',
    recordPreview: '',
    recordSubmitting: false,
    recordEditId: '',
    recordEditBatchId: '',
    // 结算发起
    settleVisible: false,
    settlePriceText: '',
    settleChoice: 'score',
    settlePlayers: [],
    settleTotalText: '',
    settleSubmitting: false,
    settleRequiredText: '',
    // 结算结果
    result: null,
    resultPlayers: [],
    resultFlowText: '',
    resultModeText: '',
    shareTokens: null,
    shareAnonymous: false,
    posterVisible: false,
    posterData: null,
    // 弹窗
    payerVisible: false,
    payerRecord: null,
    payerTitle: '待你确认',
    payerContent: '',
    revokeRespondVisible: false,
    revokeRespondText: '',
    revokeRespondSubText: '',
    revokeRespondId: '',
    settleRespondVisible: false,
    settleRespondText: '',
    settleRespondId: '',
    voteVisible: false,
    voteText: '',
    voteId: '',
    voteRemains: '',
    renewVisible: false,
    renewText: '',
    renewRemains: '',
    unbalancedVisible: false,
    unbalancedText: '',
    recordConfirmVisible: false,
    recordConfirmText: '',
    recordConfirmLabel: '',
    recordConfirmAmount: '',
    discardVisible: false,
    // 重进自愈超时 → 手动重试窗（T56）
    rejoinVisible: false,
    actionConfirmVisible: false,
    actionConfirmTitle: '',
    actionConfirmContent: '',
    actionConfirmSubText: '',
    actionConfirmConfirmText: '确认',
    actionConfirmCancelText: '取消',
    actionConfirmDanger: false,
    actionConfirmShowCancel: true,
    dissolveCoolText: '',
    settleProgressText: '',
    // 弹层
    qrVisible: false,
    qrFileID: '',
    shareVisible: false
  },

  onLoad(query) {
    const roomId = (query && query.roomId) || '';
    if (!roomId) {
      wx.reLaunch({ url: '/pages/home/home' });
      return;
    }
    this.setData({ theme: theme.get(), roomId });
    getApp().globalData.currentRoomId = roomId;
    this.offTheme = theme.onChange((t) => this.setData({ theme: t }));
    this.offStore = store.subscribe((st) => this.applyStore(st));
    this.resetTransientState();
    this._timer = setInterval(() => this.tick(), 1000);
    // 自愈首发：初始化完成后若本人已离场且房间仍在进行中，自动重新加入（单点覆盖所有入口）；
    // 后续切回由 onShow 触发，次数/间隔由 maybeRejoin 节流（T56）
    store
      .init(roomId)
      .then(() => this.maybeRejoin())
      .then(() => presence.start(roomId, false))
      .catch(() => {});
  },

  /** 重进/显式重新加载时复位页面级去重态（避免「上一房间弹过就不再弹」；openMap 由 record-list 按 roomId 复位） */
  resetTransientState() {
    this._shown = {};
    this._timeoutFired = {};
    this._unbalancedShown = {};
    this._prevBatch = null;
    this._resultAt = null;
    this._fatalHandled = false;
    this._closedHandled = false;
    this._rejoinTried = false;
    this._rejoinCount = 0;
    this._rejoinAt = 0;
    this._rejoinPending = false;
    this._rejoinGaveUp = false;
    this._rejoinToken = 0;
    this._rejoinOwner = 0;
    this._rejoinTimedOut = 0;
    this._rejoinTimeoutMs = REJOIN_TIMEOUT_MS;
    this.clearRejoinTimer();
  },

  onUnload() {
    if (this.offTheme) this.offTheme();
    if (this.offStore) this.offStore();
    if (this._timer) clearInterval(this._timer);
    this.clearRejoinTimer();
    presence.stop(true);
    store.destroy();
    try {
      getApp().globalData.currentRoomId = null;
    } catch (e) {
      // ignore
    }
  },

  onHide() {
    presence.pageHide();
  },

  onShow() {
    presence.pageShow();
    // 从设置页返回时重新应用「隐藏未生效记录」等偏好
    if (this._shownOnce) store.refresh();
    else this._shownOnce = true;
    // 切回房间时也尝试自愈（T56）：节流/次数由 maybeRejoin 内部裁决，非 left 态零副作用
    this.maybeRejoin();
  },

  // ── store → 页面
  applyStore(st) {
    if (st.phase === 'closed') {
      this.handleClosed();
      return;
    }
    if (st.phase === 'error' && st.error && ['ERR_NOT_MEMBER', 'ERR_ROOM_NOT_FOUND'].indexOf(st.error.code) >= 0) {
      if (!this._fatalHandled) {
        this._fatalHandled = true;
        toast.error(st.error);
        setTimeout(() => wx.reLaunch({ url: '/pages/home/home' }), 600);
      }
      return;
    }
    const room = st.room;
    this._members = st.members || [];
    this._meOpenid = st.me ? st.me.openid : '';
    const activeBatch = st.activeBatch;
    let batchIsInitiator = false;
    let batchMyState = '';
    if (activeBatch) {
      batchIsInitiator = activeBatch.initiatorOpenid === (st.me && st.me.openid);
      const self = (activeBatch.participants || []).find((p) => p.isMe);
      batchMyState = self ? self.state : '';
    }
    if (activeBatch && activeBatch.status !== 'collecting' && this.data.recordConfirmVisible) {
      this.closeRecordConfirm();
    }
    const data = {
      phase: st.phase,
      conn: st.conn,
      netTip:
        st.conn === 'polling'
          ? '网络不稳定，已切换为每 5 秒同步'
          : st.conn === 'reconnecting'
            ? '网络异常，正在重连'
            : '',
      room,
      me: st.me,
      members: st.members || [],
      groups: st.groups || [],
      total: st.recordCount || (st.records || []).length,
      permissions: st.permissions || {},
      statusTags: st.statusTags || [],
      settleModeText: st.settleModeText || '',
      pendingText: st.pendingText || [],
      activeBatch,
      batchIsInitiator,
      batchMyState,
      latestUnit: st.latestUnit || null,
      onlyMine: st.onlyMine,
      hasMore: !!st.recordsHasMore,
      targets: (st.members || []).filter((m) => m.state === 'active' && m.openid !== (st.me && st.me.openid))
    };
    if (room && room.status === 'settling' && room.pending && room.pending.settlement) {
      const s = room.pending.settlement;
      data.settleProgressText = `已同意 ${(s.approvedOpenids || []).length} / ${(s.requiredOpenids || []).length}`;
    }
    // 重进自愈（T56）：房态已不再是「本人离场 + 进行中」时，手动重试窗没有意义 → 自动收起
    if (this.data.rejoinVisible && (!room || !st.me || st.me.state !== 'left' || room.status !== 'playing')) {
      data.rejoinVisible = false;
    }
    this.setData(data);
    this.tick();
    this.handleModals(st);
    this.handleBatchOutcome(st);
    if (room && room.status === 'settled') this.loadResult(room.settledAt);
    presence.setCollecting(!!activeBatch && activeBatch.status === 'collecting');
  },

  reload() {
    this.resetTransientState();
    // 显式重载 = 用户主动「再试一次」：收起重试窗，并按新实例重新计数（_rejoinGaveUp 已复位）
    this.setData({ rejoinVisible: false });
    store
      .init(this.data.roomId)
      .then(() => this.maybeRejoin())
      .then(() => presence.start(this.data.roomId, false))
      .catch(() => {});
  },

  /**
   * 房间页自愈：进入页面 / 切回页面时若本人已离场（服务端 me.state==='left'）且房间仍在进行中，
   * 自动重新加入以恢复记账权限（用户裁决 1：不保持只读）。
   * 节流（T56「切回也自愈，但不过度尝试」）：
   * - 同一页面实例最多自动尝试 REJOIN_MAX_AUTO(2) 次：onLoad 首发算第 1 次，onShow 最多再 1 次；
   * - 相邻两次自动尝试间隔 ≥ REJOIN_MIN_GAP_MS(10s)：10s 内的切回/刷新不叠加请求；
   * - 已成功（me.state 变 active）、用户选过「稍后」（_rejoinGaveUp）或次数用尽 → 不再自动尝试；
   * - _rejoinPending 防并发重复；active / 非 playing / 无 room.code 时直接返回（零副作用）。
   * - 手动入口（reload / 手动重试窗）复用 tryRejoin，不受自动次数量限制。
   */
  async maybeRejoin() {
    if (this._rejoinPending || this._rejoinGaveUp) return;
    const st = store.get();
    const room = st.room;
    const me = st.me;
    if (!room || !me || !room.code) return;
    if (me.state !== 'left' || room.status !== 'playing') return;
    const count = this._rejoinCount || 0;
    if (count >= REJOIN_MAX_AUTO) return;
    const lastAt = this._rejoinAt || 0;
    const now = Date.now();
    if (lastAt && now - lastAt < REJOIN_MIN_GAP_MS) return;
    this._rejoinCount = count + 1;
    this._rejoinTried = true;
    this._rejoinAt = now;
    await this.tryRejoin();
  },

  /**
   * 执行一次 room.join 自愈（自动 / 手动重试共用）：
   * - 成功：静默（不弹 toast），再 store.refresh() 复用既有初始化后的快照/watch 通道；
   * - 失败：沿用既有错误码分支（handleRejoinFailed）；
   * - 3s 未返回：视为请求悬挂 —— 释放 _rejoinPending（允许手动重试），本轮结果作废
   *   （token 失效，迟到结果不弹 toast、不再 refresh），并弹出手动重试窗。
   */
  async tryRejoin() {
    if (this._rejoinPending) return false;
    const st = store.get();
    const room = st.room;
    const me = st.me;
    if (!room || !me || !room.code) return false;
    if (me.state !== 'left' || room.status !== 'playing') return false;
    const token = (this._rejoinToken = (this._rejoinToken || 0) + 1);
    this._rejoinOwner = token;
    this._rejoinPending = true;
    this.clearRejoinTimer();
    this._rejoinTimer = setTimeout(() => {
      this._rejoinTimer = null;
      if (this._rejoinOwner !== token) return;
      // 悬挂：先释放锁让用户能手动重试，再把本轮标记为作废
      this._rejoinPending = false;
      this._rejoinTimedOut = token;
      this.showRejoinRetry();
    }, this._rejoinTimeoutMs || REJOIN_TIMEOUT_MS);
    let joined = false;
    let failed = null;
    try {
      await api.call('room.join', { code: room.code });
      joined = true;
    } catch (e) {
      failed = e;
    } finally {
      // 只清本轮自己持有的锁/定时器（超时后已开新一轮时不得清掉新一轮的）
      if (this._rejoinOwner === token) {
        this.clearRejoinTimer();
        this._rejoinPending = false;
      }
    }
    // 本轮已超时作废（或已被手动重试的新一轮接管）：迟到结果静默丢弃
    if (this._rejoinTimedOut === token || this._rejoinOwner !== token) return false;
    if (!joined) {
      this.handleRejoinFailed(failed);
      return false;
    }
    if (this.data.rejoinVisible) this.setData({ rejoinVisible: false });
    // 复用既有刷新通道（room.get）；watch 订阅只在 store.init 内建立，refresh 不会重复订阅
    await store.refresh();
    return true;
  },

  clearRejoinTimer() {
    if (this._rejoinTimer) {
      clearTimeout(this._rejoinTimer);
      this._rejoinTimer = null;
    }
  },

  /** 自动尝试 3s 未成功 → 手动重试窗（已重新成为 active / 已选稍后 / 房态不再可加入时不弹） */
  showRejoinRetry() {
    if (this._rejoinGaveUp) return;
    const st = store.get();
    if (!st.room || !st.me || st.me.state !== 'left' || st.room.status !== 'playing' || !st.room.code) return;
    this.setData({ rejoinVisible: true });
  },

  /** 手动重试窗：重新加入（不受自动次数/间隔限制，仍由 _rejoinPending 防重复） */
  async rejoinRetry() {
    this.setData({ rejoinVisible: false });
    await this.tryRejoin();
  },

  /** 手动重试窗：稍后 → 保持只读，不再自动尝试（手动 reload / 下次进入仍可再试） */
  rejoinLater() {
    this._rejoinGaveUp = true;
    this.clearRejoinTimer();
    this.setData({ rejoinVisible: false });
  },

  /** 自愈 join 失败按错误码分支提示，不静默失败 */
  handleRejoinFailed(e) {
    const code = e && e.code;
    if (code === 'ERR_ROOM_LOCKED') {
      // 结算中 / 解散投票中：房态优先生效（CR-02），保持只读
      toast.show('房间结算或解散中，暂时无法重新加入，当前为只读');
    } else if (code === 'ERR_ROOM_NOT_FOUND' || code === 'ERR_ROOM_DISBANDED') {
      toast.show('房间已解散');
      this.backHome(600);
    } else {
      toast.error(e);
    }
  },

  backHome(delay) {
    setTimeout(() => wx.reLaunch({ url: '/pages/home/home' }), delay || 600);
  },

  handleClosed() {
    if (this._closedHandled) return;
    this._closedHandled = true;
    toast.show('房间已解散');
    setTimeout(() => wx.reLaunch({ url: '/pages/home/home' }), 600);
  },

  handleBatchOutcome(st) {
    if (this.data.recordConfirmVisible && (!st.activeBatch || st.activeBatch.status !== 'collecting')) {
      this.closeRecordConfirm();
    }
    if (this.data.recordVisible && this.data.recordMode === 'unspecified' && (!st.activeBatch || st.activeBatch.status !== 'collecting')) {
      this.hideRecord();
    }
    const prev = this._prevBatch;
    this._prevBatch = st.activeBatch ? { id: st.activeBatch.batchId, status: st.activeBatch.status } : null;
    if (!prev || prev.status !== 'collecting' || st.activeBatch) return;
    const batch = (st.batches || []).find((b) => b.batchId === prev.id);
    if (!batch) return;
    if (batch.status === 'balanced') {
      toast.show('本次对账账平，计分已生效');
    } else if (
      batch.status === 'cancelled' &&
      ['manual', 'timeout', 'all_responded'].indexOf(batch.closeTrigger) >= 0 &&
      !this._unbalancedShown[prev.id]
    ) {
      this._unbalancedShown[prev.id] = true;
      const n = (batch.entries || []).length;
      this.setData({
        unbalancedVisible: true,
        unbalancedText: `本次对账未平：应收 ${batch.creditTotal} / 应付 ${batch.debitTotal} / 差额 ${Math.abs(
          Number(batch.diff) || 0
        )}；本批 ${n} 笔已撤销，可重新输入。`
      });
    }
  },

  /** 确认失败后复位去重键，使弹窗可在下次刷新自动重现（审查报告 P1-12） */
  rearmModal(key) {
    if (this._shown) this._shown[key] = '';
    store.refresh();
  },

  nameOf(openid) {
    if (openid === this._meOpenid) return '我';
    const m = (this._members || []).find((x) => x.openid === openid);
    return m ? m.nickName : '玩家';
  },

  /** 撤回影响人（回退量口径，与后端一致；数据异常时降级为空 → 文案走 unitLabel 回退） */
  revokeAffectedOf(targetType, records) {
    try {
      return revokeCore.affectedPlayers({ type: targetType, records: records || [] });
    } catch (e) {
      return [];
    }
  },

  /**
   * 发起撤回二次确认的结构化入参（笔数 / 合计分 / 影响人数 / 时间，口径同 label.revokeCopy）
   * @param {'record'|'batch'} targetType
   * @param {object|string} target 记录视图 或 batchId
   * @returns {{input:object, timeText:string}}
   */
  revokeConfirmInput(targetType, target) {
    if (targetType === 'batch') {
      const group = (this.data.groups || []).find((g) => g.type === 'batch' && g.batchId === target);
      const records = (group && group.records) || [];
      return {
        input: {
          typeText: '本批对账',
          targetType: 'batch',
          targetIds: records.map((r) => r._id),
          // 整批口径：合计分 = 批次 creditTotal（= Σ正回退量）
          unitAmount: Number((group && group.creditTotal) || 0),
          affected: this.revokeAffectedOf('batch', records)
        },
        // 批次文档不在页面态里，时间用分组已格式化的 timeText（同 recordTimeText 口径）
        timeText: (group && group.timeText) || ''
      };
    }
    const record = target || {};
    return {
      input: {
        typeText: '这笔计分',
        targetType: 'record',
        targetIds: record._id ? [record._id] : [],
        unitAt: Number(record.effectiveAt || record.createdAt || 0),
        unitAmount: Number(record.amount) || 0,
        affected: this.revokeAffectedOf('record', [record]),
        unitLabel: record.mainText || ''
      },
      timeText: ''
    };
  },

  /** 发起撤回成功后的 toast：用 revoke.request 返回的真实汇总拼副文案 */
  revokeToastText(out, input) {
    const o = out || {};
    const merged = Object.assign({}, input || {});
    if (o.unitAt) merged.unitAt = o.unitAt;
    if (o.unitAmount !== undefined && o.unitAmount !== null) merged.unitAmount = o.unitAmount;
    if (Array.isArray(o.affected)) merged.affected = o.affected;
    if (o.unitLabel) merged.unitLabel = o.unitLabel;
    const copy = label.revokeCopy(merged);
    const base = o.autoPassed ? '已撤回，净分已回退' : '撤回已发出，等待确认';
    return copy.fallback || !copy.summary ? base : `${base} · ${copy.summary}`;
  },

  // ── 弹窗调度（每个请求只弹一次）
  /** 待办模态首次弹出轻震一次：尊重「待办震动提醒」开关；去重由 _shown.* 保证 */
  tapPendingHaptic() {
    if (prefs.hapticPending()) haptics.tap();
  },

  handleModals(st) {
    const room = st.room;
    if (!room) return;
    const p = room.pending || {};

    // 付款方确认（模态、不可关闭）
    const charge = st.pendingCharge;
    if (charge && room.status === 'playing') {
      if (this._shown.payer !== charge._id) {
        this._shown.payer = charge._id;
        this.tapPendingHaptic();
        this.setData({
          payerVisible: true,
          payerRecord: charge,
          payerContent: `${this.nameOf(charge.creatorOpenid)} 向你收取 ${charge.amount} 分，是否确认支付？`
        });
      }
    } else if (this.data.payerVisible) {
      this.setData({ payerVisible: false, payerRecord: null });
      this._shown.payer = '';
    }

    // 撤回确认
    const revoke = p.revoke;
    const revokeNeedMe =
      revoke &&
      revoke.initiatorOpenid !== this._meOpenid &&
      (revoke.requiredOpenids || []).indexOf(this._meOpenid) >= 0 &&
      (revoke.approvedOpenids || []).indexOf(this._meOpenid) < 0;
    if (revokeNeedMe && this._shown.revoke !== revoke.requestId) {
      this._shown.revoke = revoke.requestId;
      this.tapPendingHaptic();
      // 三段式：对象 / 汇总 / 确认进度；存量 pending 缺结构化字段时自动回退 unitLabel 单行文案
      const copy = label.revokeCopy(
        {
          initiatorName: this.nameOf(revoke.initiatorOpenid),
          targetType: revoke.targetType,
          targetIds: revoke.targetIds,
          unitAt: revoke.unitAt,
          unitAmount: revoke.unitAmount,
          affected: revoke.affected,
          approvedOpenids: revoke.approvedOpenids,
          requiredOpenids: revoke.requiredOpenids,
          unitLabel: revoke.unitLabel
        },
        { now: Date.now() + api.clockOffset() }
      );
      this.setData({
        revokeRespondVisible: true,
        revokeRespondId: revoke.requestId,
        revokeRespondText: copy.contentText,
        revokeRespondSubText: copy.progress
      });
    }

    // 结算同意
    const settle = p.settlement;
    const settleNeedMe =
      settle &&
      (settle.requiredOpenids || []).indexOf(this._meOpenid) >= 0 &&
      (settle.approvedOpenids || []).indexOf(this._meOpenid) < 0;
    if (settleNeedMe && this._shown.settle !== settle.settlementId) {
      this._shown.settle = settle.settlementId;
      this.tapPendingHaptic();
      const amountLine =
        room.settleMode === 'money' ? `按 ${format.price(settle.unitPriceCents)} 元/分换算。` : '只记分，不换算。';
      this.setData({
        settleRespondVisible: true,
        settleRespondId: settle.settlementId,
        settleRespondText: `${this.nameOf(settle.initiatorOpenid)} 发起结算。${amountLine}是否同意？`
      });
    }

    // 解散投票
    const dis = p.dissolve;
    const voteNeedMe =
      dis &&
      dis.initiatorOpenid !== this._meOpenid &&
      (dis.voters || []).indexOf(this._meOpenid) >= 0 &&
      (dis.approvedOpenids || []).indexOf(this._meOpenid) < 0;
    if (voteNeedMe && this._shown.vote !== dis.dissolveId) {
      this._shown.vote = dis.dissolveId;
      this.tapPendingHaptic();
      this.setData({
        voteVisible: true,
        voteId: dis.dissolveId,
        voteText: '房主申请解散房间，是否同意？解散后实时数据清空且不可恢复。'
      });
    }

    // 续期
    const renew = p.renew;
    const renewNeedMe =
      room.renewState === 'pending' &&
      renew &&
      (renew.requiredOpenids || []).indexOf(this._meOpenid) >= 0 &&
      (renew.approvedOpenids || []).indexOf(this._meOpenid) < 0;
    if (renewNeedMe && this._shown.renew !== renew.deadlineAt) {
      this._shown.renew = renew.deadlineAt;
      this.tapPendingHaptic();
      this.setData({ renewVisible: true, renewText: '房间即将到期，是否续期？' });
    }
  },

  tick() {
    const offset = api.clockOffset();
    const now = Date.now() + offset;
    const patch = {};
    const batch = this.data.activeBatch;
    if (batch && batch.status !== 'collecting') {
      if (this.data.recordConfirmVisible) this.closeRecordConfirm();
      if (this.data.recordVisible && this.data.recordMode === 'unspecified') this.hideRecord();
    }
    if (batch && batch.deadlineAt) {
      const remain = time.remainMs(batch.deadlineAt, offset, Date.now());
      patch.batchRemainsText = time.countdownText(remain);
      patch.batchUrgent = remain <= 5000;
      if (remain <= 0 && batch.status === 'collecting' && !this._timeoutFired[batch.batchId]) {
        this._timeoutFired[batch.batchId] = true;
        this.closeRecordConfirm();
        if (this.data.recordVisible && this.data.recordMode === 'unspecified') this.hideRecord();
        api
          .call('batch.reconcile', { roomId: this.data.roomId, batchId: batch.batchId, trigger: 'timeout' })
          .catch(() => {});
      }
    }
    const room = this.data.room;
    if (room) {
      const p = room.pending || {};
      if (p.settlement && p.settlement.settleExpiresAt) {
        const remain = Math.max(0, p.settlement.settleExpiresAt - now);
        const hours = Math.floor(remain / 3600000);
        const mins = Math.floor((remain % 3600000) / 60000);
        patch.settleRemainText = remain > 0 ? `剩余 ${hours} 小时 ${mins} 分` : '待超时处理';
      }
      if (p.dissolve && p.dissolve.deadlineAt) {
        patch.voteRemains = time.countdownText(Math.max(0, p.dissolve.deadlineAt - now));
      }
      if (p.renew && p.renew.deadlineAt) {
        patch.renewRemains = time.countdownText(Math.max(0, p.renew.deadlineAt - now));
      }
      if (room.ownerDissolveCooldownUntil && room.ownerDissolveCooldownUntil > now) {
        patch.dissolveCoolText = `解散冷却中，剩余 ${Math.ceil((room.ownerDissolveCooldownUntil - now) / 60000)} 分钟`;
      } else {
        patch.dissolveCoolText = '';
      }
    }
    if (Object.keys(patch).length) this.setData(patch);
  },

  // ── 结果
  async loadResult(settledAt) {
    if (this._resultAt === settledAt) return;
    this._resultAt = settledAt;
    try {
      const r = await api.call('settle.result', { roomId: this.data.roomId });
      const players = (r.players || []).map((p) => {
        const amountCents = p.amountCents;
        let amountText = '';
        let amountValue = '';
        let amountLabel = '';
        let amountClass = 'zero';
        if (r.settleMode === 'money') {
          if (amountCents > 0) {
            amountValue = `${format.yuan(amountCents)} 元`;
            amountLabel = '应收';
            amountText = `${amountValue} · 应收`;
            amountClass = 'pos';
          } else if (amountCents < 0) {
            amountValue = `${format.yuan(-amountCents)} 元`;
            amountLabel = '应付';
            amountText = `${amountValue} · 应付`;
            amountClass = 'neg';
          } else {
            amountValue = '0 元';
            amountLabel = '—';
            amountText = '0 元';
          }
        }
        return Object.assign({}, p, {
          scoreText: format.score(p.netScore),
          scoreClass: format.scoreClass(p.netScore),
          amountText,
          amountValue,
          amountLabel,
          amountClass,
          avatarColor: format.avatarColor(p.openid || p.nickName),
          avatarText: format.avatarText(p.nickName),
          isMe: p.openid === this._meOpenid
        });
      });
      // 结算结果改为当前用户口径：毛收入 / 毛支出 / 净额（不再显示房间总额校验文案）
      const st = store.get();
      const flow = label.settlementFlow({
        meOpenid: this._meOpenid,
        settleMode: r.settleMode,
        unitPriceCents: r.unitPriceCents,
        result: r,
        records: (st && st.records) || [],
        batches: (st && st.batches) || []
      });
      this.setData({
        result: r,
        resultPlayers: players,
        resultFlowText: label.settlementFlowText(flow),
        resultModeText: r.settleMode === 'money' ? `按每分 ${format.price(r.unitPriceCents)} 元换算` : '只记分 · 不换算',
        shareTokens: r.shareTokens || null
      });
    } catch (e) {
      // 结果加载失败不阻断页面，保留 Room 视图
    }
  },

  buildPosterData() {
    const r = this.data.result;
    if (!r) return null;
    const anon = this.data.shareAnonymous;
    const players = this.data.resultPlayers.map((p, i) => ({
      label: anon ? `玩家 ${i + 1}` : p.nickName,
      netScore: p.netScore,
      amountCents: p.amountCents,
      isMvp: p.isMvp
    }));
    return {
      roomCode: r.roomCode,
      settledAt: r.settledAt,
      settleMode: r.settleMode,
      unitPriceCents: r.unitPriceCents,
      players,
      totals: r.totals
    };
  },

  // ── 记账
  openRecord() {
    if (this.data.room && this.data.room.status !== 'playing') {
      toast.show('房间当前不可记账');
      return;
    }
    if (!this.data.permissions.canRecord) {
      toast.show('房间当前不可记账');
      return;
    }
    this.setData({
      recordVisible: true,
      recordQuick: false,
      recordQuickTarget: '',
      recordQuickName: '',
      recordFocus: false,
      recordMode: 'pay',
      recordTarget: '',
      recordAmount: 0,
      recordDirection: 'credit',
      recordPreview: '我 付 — 0 分 · 提交即生效',
      recordEditId: '',
      recordEditBatchId: ''
    });
  },

  /** 头像快捷记账（C-05）：点其他玩家头像锁定对象，默认我支出 */
  onPlayerTap(e) {
    const openid = e && e.detail && e.detail.openid;
    if (!openid) return;
    if (openid === this._meOpenid) {
      wx.navigateTo({ url: '/pages/me/me' });
      return;
    }
    const member = (this.data.members || []).find((m) => m.openid === openid);
    if (!member) return;
    if (member.state === 'left' || member.isLeave) {
      toast.show('该玩家已离场，不可记账');
      return;
    }
    const room = this.data.room;
    if (!room || room.status !== 'playing') {
      const status = room && room.status;
      toast.show(
        status === 'settling'
          ? '结算中不可记账'
          : status === 'settled'
            ? '房间已结算，不可记账'
            : status === 'dissolving'
              ? '解散投票中不可记账'
              : '房间当前不可记账'
      );
      return;
    }
    if (!this.data.permissions.canRecord) {
      toast.show('房间当前不可记账');
      return;
    }
    this.setData(
      {
        recordVisible: true,
        recordQuick: true,
        recordQuickTarget: openid,
        recordQuickName: member.nickName,
        recordQuickAvatarColor: member.avatarColor,
        recordQuickAvatarText: member.avatarText,
        recordQuickAvatarFileID: member.avatarFileID || '',
        recordFocus: false,
        recordMode: 'pay',
        recordTarget: openid,
        recordAmount: 0,
        recordDirection: 'credit',
        recordPreview: `我 付 ${member.nickName} 0 分 · 提交即生效`,
        recordEditId: '',
        recordEditBatchId: ''
      },
      () => {
        this.updatePreview();
        // 等 sheet 动画与输入框挂载后再聚焦
        setTimeout(() => {
          if (this.data.recordVisible && this.data.recordQuick) this.setData({ recordFocus: true });
        }, 320);
      }
    );
  },

  openEditBatch() {
    const batch = this.data.activeBatch;
    if (!batch) return;
    const entries = batch.entries || [];
    const mine = entries.find((e) => e.openid === this._meOpenid);
    const initiatorEntry =
      entries.find((e) => e.openid === batch.initiatorOpenid) || (entries.length ? entries[0] : null);
    // 发起方选「我应付」→ 其他人默认「我应收」；反之亦然
    const defaultDirection = initiatorEntry && initiatorEntry.direction === 'credit' ? 'debit' : 'credit';
    this.setData({
      recordVisible: true,
      recordQuick: false,
      recordQuickTarget: '',
      recordFocus: false,
      recordMode: 'unspecified',
      recordTarget: '',
      recordAmount: mine ? mine.amount : 0,
      recordDirection: mine ? mine.direction : defaultDirection,
      recordEditId: mine ? mine.recordId : '',
      recordEditBatchId: batch.batchId
    });
    this.updatePreview();
    if (!mine) {
      setTimeout(() => {
        if (this.data.recordVisible) this.setData({ recordFocus: true });
      }, 320);
    }
  },

  hideRecord() {
    this.setData({
      recordVisible: false,
      recordQuick: false,
      recordQuickTarget: '',
      recordQuickName: '',
      recordFocus: false
    });
  },

  async closeRecord() {
    if (this.data.recordSubmitting) return;
    // 快捷模式的对象是锁定的，不算「已输入」；只有金额 > 0 才提示放弃
    const hasInput = this.data.recordAmount > 0 || (!this.data.recordQuick && this.data.recordTarget);
    if (hasInput) {
      const ok = await this.askDiscard();
      if (!ok) return;
    }
    this.hideRecord();
  },

  askDiscard() {
    return new Promise((resolve) => {
      this._discardResolve = resolve;
      this.setData({ discardVisible: true });
    });
  },

  onDiscardConfirm() {
    this.finishDiscard(true);
  },

  onDiscardCancel() {
    this.finishDiscard(false);
  },

  finishDiscard(ok) {
    const resolve = this._discardResolve;
    this._discardResolve = null;
    this.setData({ discardVisible: false });
    if (resolve) resolve(!!ok);
  },

  setRecordMode(e) {
    const mode = e.currentTarget.dataset.mode;
    // 头像快捷模式只允许「我支出 / 我收取」，且对象锁定
    if (this.data.recordQuick && mode !== 'pay' && mode !== 'charge') return;
    this.setData(
      {
        recordMode: mode,
        recordTarget: this.data.recordQuick ? this.data.recordQuickTarget : ''
      },
      () => this.updatePreview()
    );
  },

  setDirection(e) {
    this.setData({ recordDirection: e.currentTarget.dataset.dir }, () => this.updatePreview());
  },

  pickTarget(e) {
    this.setData({ recordTarget: e.currentTarget.dataset.openid }, () => this.updatePreview());
  },

  onRecordAmount(e) {
    this.setData({ recordAmount: e.detail.value }, () => this.updatePreview());
  },

  updatePreview() {
    const { recordMode, recordTarget, recordAmount, recordDirection, recordQuick, recordQuickName } = this.data;
    const amount = Number(recordAmount) || 0;
    const name = recordQuick ? recordQuickName : recordTarget ? this.nameOf(recordTarget) : '—';
    let preview = '';
    if (recordMode === 'pay') preview = `我 付 ${name} ${amount} 分 · 提交即生效`;
    else if (recordMode === 'charge') preview = `我 收 ${name} ${amount} 分 · 等待对方确认`;
    else preview = `我 ${recordDirection === 'credit' ? '应收' : '应付'} ${amount} 分 · 进入本次对账`;
    this.setData({ recordPreview: preview });
  },

  askConfirm(opts) {
    const o = opts || {};
    return new Promise((resolve) => {
      this._actionConfirmResolve = resolve;
      this.setData({
        actionConfirmVisible: true,
        actionConfirmTitle: o.title || '提示',
        actionConfirmContent: o.content || '',
        actionConfirmSubText: o.subContent || '',
        actionConfirmConfirmText: o.confirmText || '确认',
        actionConfirmCancelText: o.cancelText || '取消',
        actionConfirmDanger: !!o.danger,
        actionConfirmShowCancel: o.showCancel !== false
      });
    });
  },

  onActionConfirm() {
    this.finishActionConfirm(true);
  },

  onActionConfirmCancel() {
    this.finishActionConfirm(false);
  },

  finishActionConfirm(ok) {
    const resolve = this._actionConfirmResolve;
    this._actionConfirmResolve = null;
    this.setData({ actionConfirmVisible: false });
    if (resolve) resolve(!!ok);
  },
  askRecordConfirm(opts) {
    const o = typeof opts === 'string' ? { content: opts } : opts || {};
    return new Promise((resolve) => {
      this._recordConfirmResolve = resolve;
      this.setData({
        recordConfirmVisible: true,
        recordConfirmText: o.content || '',
        recordConfirmLabel: o.label || '',
        recordConfirmAmount: o.amount || ''
      });
    });
  },

  onRecordConfirm() {
    this.finishRecordConfirm(true);
  },

  onRecordConfirmCancel() {
    this.finishRecordConfirm(false);
  },

  finishRecordConfirm(ok) {
    const resolve = this._recordConfirmResolve;
    this._recordConfirmResolve = null;
    this.setData({ recordConfirmVisible: false, recordConfirmLabel: '', recordConfirmAmount: '' });
    if (resolve) resolve(!!ok);
  },

  closeRecordConfirm() {
    if (this.data.recordConfirmVisible) this.finishRecordConfirm(false);
  },
  async submitRecord() {
    if (this.data.recordSubmitting) return;
    const { recordMode, recordAmount, recordDirection, recordEditId, recordQuick, recordQuickTarget } = this.data;
    const target = recordQuick ? recordQuickTarget : this.data.recordTarget;
    const amount = Number(recordAmount) || 0;
    if (recordMode !== 'unspecified' && !target) {
      toast.show(recordMode === 'pay' ? '请选择收款方' : '请选择付款方');
      return;
    }
    if (!amount || amount < 1) {
      toast.show('请输入积分');
      return;
    }
    if (amount > MAX_AMOUNT) {
      toast.show('积分需不超过 999999');
      return;
    }
    const name = recordQuick ? this.data.recordQuickName : this.nameOf(target);
    const directionLabel = recordDirection === 'credit' ? '应收' : '应付';
    let confirmContent = '';
    let confirmLabel = '';
    if (recordMode === 'pay') {
      confirmContent = `确认向 ${name} 支付？`;
      confirmLabel = '支付';
    } else if (recordMode === 'charge') {
      confirmContent = `确认向 ${name} 收取？`;
      confirmLabel = '收取';
    } else {
      confirmContent = '确认提交本次不指定收付？';
      confirmLabel = directionLabel;
    }
    if (!(recordMode === 'unspecified' && recordEditId)) {
      const ok = await this.askRecordConfirm({
        content: confirmContent,
        label: confirmLabel,
        amount: `${amount} 分`
      });
      if (!ok) return;
    }

    this.setData({ recordSubmitting: true });
    try {
      if (recordMode === 'pay') {
        await api.call('record.pay', { roomId: this.data.roomId, toOpenid: target, amount });
        toast.success('已支付并生效');
      } else if (recordMode === 'charge') {
        await api.call('record.chargeCreate', { roomId: this.data.roomId, fromOpenid: target, amount });
        toast.show('已发起收取，等待对方确认');
      } else {
        const payload = { roomId: this.data.roomId, direction: recordDirection, amount };
        if (recordEditId) payload.replaceRecordId = recordEditId;
        await api.call('record.unspecifiedSubmit', payload);
        toast.show(recordEditId ? '已修改本次输入' : '已发起对账，30 秒内可继续输入');
      }
      this.setData({ recordSubmitting: false });
      this.hideRecord();
      await store.refresh();
    } catch (e) {
      this.setData({ recordSubmitting: false });
      toast.error(e);
      if (e && e.code === 'ERR_BATCH_ALREADY_INPUT') {
        this.hideRecord();
      }
    }
  },

  // ── 记录
  toggleOnlyMine() {
    store.setOnlyMine(!this.data.onlyMine);
  },

  loadMoreRecords() {
    store.loadMore();
  },

  onRecordRevoke(e) {
    const record = (e.detail && e.detail.record) || (e.currentTarget && e.currentTarget.dataset.record);
    if (!record) return;
    this.requestRevokeRecord(record);
  },

  async requestRevokeRecord(record) {
    const { input, timeText } = this.revokeConfirmInput('record', record);
    const copy = label.revokeCopy(input, { timeText, now: Date.now() + api.clockOffset() });
    const ok = await this.askConfirm({
      title: '撤回这笔计分？',
      content: copy.contentText,
      subContent: copy.fallback ? '' : '需相关玩家确认，全部同意后才回退净分。',
      confirmText: '确认撤回'
    });
    if (!ok) return;
    try {
      const out = await api.call('revoke.request', { roomId: this.data.roomId, targetType: 'record', targetId: record._id });
      toast.show(this.revokeToastText(out, input));
      await store.refresh();
    } catch (e) {
      toast.error(e);
    }
  },

  async requestRevokeBatch(e) {
    const batchId = e.detail && e.detail.batchId;
    if (!batchId) return;
    const { input, timeText } = this.revokeConfirmInput('batch', batchId);
    const copy = label.revokeCopy(input, { timeText, now: Date.now() + api.clockOffset() });
    const ok = await this.askConfirm({
      title: '撤回本批对账？',
      content: copy.contentText,
      subContent: copy.fallback ? '' : '整批计分将回退，匹配作废。需所有净分受影响的玩家确认。',
      confirmText: '确认撤回'
    });
    if (!ok) return;
    try {
      const out = await api.call('revoke.request', { roomId: this.data.roomId, targetType: 'batch', targetId: batchId });
      toast.show(this.revokeToastText(out, input));
      await store.refresh();
    } catch (e) {
      toast.error(e);
    }
  },

  async respondRevoke(accept) {
    const id = this.data.revokeRespondId;
    this.setData({ revokeRespondVisible: false });
    if (!id) return;
    try {
      const out = await api.call('revoke.respond', { roomId: this.data.roomId, revokeId: id, accept });
      toast.show(accept ? (out.status === 'passed' ? '已撤回，净分已回退' : '已同意，等待其他玩家') : '已拒绝本次撤回');
      await store.refresh();
    } catch (e) {
      toast.error(e);
      this.rearmModal('revoke');
    }
  },

  onChargeRespond(e) {
    const record = e.detail && e.detail.record;
    if (!record) return;
    this.setData({
      payerVisible: true,
      payerRecord: record,
      payerContent: `${this.nameOf(record.creatorOpenid)} 向你收取 ${record.amount} 分，是否确认支付？`
    });
  },

  async respondPayer(accept) {
    const record = this.data.payerRecord;
    this.setData({ payerVisible: false, payerRecord: null });
    if (!record) return;
    try {
      await api.call('record.chargeRespond', { roomId: this.data.roomId, recordId: record._id, accept });
      toast.show(accept ? '已确认支付' : '已拒绝本次收取');
      await store.refresh();
    } catch (e) {
      toast.error(e);
      this.rearmModal('payer');
    }
  },

  async cancelCharge(e) {
    const record = e.detail && e.detail.record;
    if (!record) return;
    const ok = await this.askConfirm({ title: '取消本次收取？', content: '取消后对方无需处理，净分不变。', confirmText: '取消请求' });
    if (!ok) return;
    try {
      await api.call('record.chargeCancel', { roomId: this.data.roomId, recordId: record._id });
      toast.show('已取消本次收取');
      await store.refresh();
    } catch (e2) {
      toast.error(e2);
    }
  },

  // ── 对账窗口
  async onNoWin() {
    const batch = this.data.activeBatch;
    if (!batch) return;
    const mine = (batch.entries || []).find((e) => e.openid === this._meOpenid);
    if (mine) {
      const ok = await this.askConfirm({
        title: '标记无输赢',
        content: '将清除你的本次输入，确定无输赢？',
        confirmText: '确认'
      });
      if (!ok) return;
    }
    try {
      await api.call('record.noWin', { roomId: this.data.roomId, batchId: batch.batchId });
      toast.show('已标记本人本次无输赢');
      await store.refresh();
    } catch (e) {
      toast.error(e);
    }
  },

  async onReinput() {
    const batch = this.data.activeBatch;
    if (!batch) return;
    const ok = await this.askConfirm({
      title: '取消本次对账？',
      content: '所有人已输入的内容将清空，不影响净分。',
      confirmText: '确认'
    });
    if (!ok) return;
    try {
      await api.call('batch.reinput', { roomId: this.data.roomId, batchId: batch.batchId });
      toast.show('已取消本次对账，请重新输入');
      await store.refresh();
    } catch (e) {
      toast.error(e);
    }
  },

  async onReconcileNow() {
    const batch = this.data.activeBatch;
    if (!batch) return;
    try {
      this.setData({ 'activeBatch.status': 'reconciling' });
      const out = await api.call('batch.reconcile', { roomId: this.data.roomId, batchId: batch.batchId, trigger: 'manual' });
      if (out && out.result === 'balanced') toast.show('本次对账账平，计分已生效');
      await store.refresh();
    } catch (e) {
      toast.error(e);
      await store.refresh();
    }
  },

  async onWithdrawInput() {
    const batch = this.data.activeBatch;
    if (!batch) return;
    try {
      await api.call('record.unspecifiedWithdraw', { roomId: this.data.roomId, batchId: batch.batchId });
      toast.show('已撤回本次输入');
      await store.refresh();
    } catch (e) {
      toast.error(e);
    }
  },

  // ── 结算
  openSettle() {
    if (!this.data.room) return;
    const priceText = this.data.room.unitPriceCents ? format.price(this.data.room.unitPriceCents) : '';
    const others = (this.data.members || []).filter((m) => m.state === 'active' && m.openid !== this._meOpenid);
    const required = others.length ? `需 ${others.length} 位在房玩家确认` : '无需他人确认，将直接生效';
    this.setData({ settleVisible: true, settleChoice: this.data.room.settleMode || 'score', settlePriceText: priceText, settleRequiredText: required }, () => this.refreshSettlePreview());
  },

  closeSettle() {
    if (this.data.settleSubmitting) return;
    this.setData({ settleVisible: false });
  },

  pickSettleMode(e) {
    const mode = e.currentTarget.dataset.mode;
    if (mode !== 'score' && mode !== 'money') return;
    this.setData({ settleChoice: mode }, () => this.refreshSettlePreview());
  },

  onSettlePrice(e) {
    this.setData({ settlePriceText: String(e.detail.value || '').replace(/[^\d.]/g, '') }, () => this.refreshSettlePreview());
  },

  currentPriceCents() {
    if (this.data.settleChoice !== 'money') return null;
    const parsed = money.parsePriceToCents(this.data.settlePriceText);
    return parsed.ok ? parsed.cents : null;
  },

  refreshSettlePreview() {
    const room = this.data.room;
    if (!room) return;
    const price = this.currentPriceCents();
    const mode = this.data.settleChoice;
    const players = (this.data.members || [])
      .slice()
      .sort((a, b) => b.netScore - a.netScore)
      .map((m) => {
        const cents = mode === 'money' && price ? money.amountCents(m.netScore, price) : null;
        return {
          openid: m.openid,
          nickName: m.nickName,
          netScore: m.netScore,
          scoreText: format.score(m.netScore),
          scoreClass: format.scoreClass(m.netScore),
          amountText: cents === null ? '' : `${format.yuan(Math.abs(cents))} 元`,
          amountClass: cents === null ? '' : cents > 0 ? 'pos' : cents < 0 ? 'neg' : 'zero',
          avatarColor: m.avatarColor,
          avatarText: m.avatarText
        };
      });
    // 结算确认预览：房间尚未结算，客户端只持有最近 50 条记录窗口（room.get 裁剪），
    // 本机推导毛收入/毛支出在 >50 笔时会算少（T60 回归），所以这里只给当前用户净分，
    // 收支明细以结算结果页为准（后端用全量 records+batches 写入 settlement.result）。
    const me = (this.data.members || []).find((m) => m.openid === this._meOpenid);
    const netScore = Number((me && me.netScore) || 0);
    let totalText;
    if (mode === 'money' && !price) {
      totalText = '输入单价后显示换算结果';
    } else if (mode === 'money') {
      const cents = money.amountCents(netScore, price);
      const netMoneyText = cents > 0 ? `净得 ${format.yuan(cents)} 元` : cents < 0 ? `净付 ${format.yuan(-cents)} 元` : '收支相抵';
      totalText = `${netMoneyText} · 收支明细结算后可见`;
    } else {
      const netScoreText = netScore > 0 ? `净得 ${netScore} 分` : netScore < 0 ? `净付 ${-netScore} 分` : '收支相抵';
      totalText = `${netScoreText} · 收支明细结算后可见`;
    }
    this.setData({ settlePlayers: players, settleTotalText: totalText });
  },

  async submitSettle() {
    if (this.data.settleSubmitting) return;
    const room = this.data.room;
    const mode = this.data.settleChoice;
    let unitPriceCents = null;
    if (mode === 'money') {
      const parsed = money.parsePriceToCents(this.data.settlePriceText);
      if (!parsed.ok) {
        toast.show(parsed.code === 'ERR_PRICE_REQUIRED' ? '请输入每分对应金额' : '金额格式不正确');
        return;
      }
      unitPriceCents = parsed.cents;
    }
    this.setData({ settleSubmitting: true });
    try {
      const out = await api.call('settle.request', { roomId: this.data.roomId, settleMode: mode, unitPriceCents });
      this.setData({ settleVisible: false, settleSubmitting: false });
      if (out.autoPassed) {
        toast.show('结算已生效');
      } else {
        toast.show('已发起结算，等待其他玩家确认');
      }
      await store.refresh();
    } catch (e) {
      this.setData({ settleSubmitting: false });
      toast.error(e);
    }
  },

  async respondSettle(accept) {
    const id = this.data.settleRespondId;
    this.setData({ settleRespondVisible: false });
    if (!id) return;
    try {
      const out = await api.call('settle.respond', { roomId: this.data.roomId, settlementId: id, accept });
      toast.show(accept ? (out.status === 'passed' ? '结算已生效' : '已同意，等待其他玩家') : '已拒绝本次结算');
      await store.refresh();
    } catch (e) {
      toast.error(e);
      this.rearmModal('settle');
    }
  },

  // ── 解散 / 续期
  async onDissolve() {
    const room = this.data.room;
    if (!room) return;
    // 不再用客户端 permissions 硬拦：以服务端校验为准，避免单人房/缓存导致点不动
    if (this.data.dissolveCoolText) {
      toast.show(this.data.dissolveCoolText);
      return;
    }
    const settled = room.status === 'settled';
    const activeCount = this.data.members.filter((m) => m.state === 'active').length;
    const sole = activeCount <= 1;
    const unsettledText = sole
      ? '当前仅你在房间。解散后离线玩家的数据将被清空且不可恢复，确认解散？'
      : `解散后实时数据清空且不可恢复。需当前在线玩家全票同意（在线 ${activeCount} 人）。`;
    const ok = await this.askConfirm({
      title: '解散房间',
      content: settled ? '解散后房间实时数据清空，历史快照仍保留 7 天。' : unsettledText,
      confirmText: settled || sole ? '确认解散' : '发起解散',
      danger: true
    });
    if (!ok) return;
    try {
      const out = await api.call('room.dissolveRequest', { roomId: this.data.roomId });
      if (out.autoPassed) {
        toast.show(settled ? '房间已解散，历史快照保留 7 天' : '房间已解散');
        presence.stop(false);
        setTimeout(() => wx.reLaunch({ url: '/pages/home/home' }), 600);
      } else {
        toast.show('解散申请已发出，等待在线玩家确认');
        await store.refresh();
      }
    } catch (e) {
      toast.error(e);
    }
  },

  async respondVote(accept) {
    const id = this.data.voteId;
    this.setData({ voteVisible: false });
    if (!id) return;
    try {
      const out = await api.call('room.dissolveRespond', { roomId: this.data.roomId, dissolveId: id, accept });
      if (out.dissolved) {
        toast.show('房间已解散');
        presence.stop(false);
        setTimeout(() => wx.reLaunch({ url: '/pages/home/home' }), 600);
      } else {
        toast.show(accept ? '已同意，等待其他玩家' : '已拒绝，本次解散失败');
        await store.refresh();
      }
    } catch (e) {
      toast.error(e);
      this.rearmModal('vote');
    }
  },

  async respondRenew(accept) {
    this.setData({ renewVisible: false });
    try {
      const out = await api.call('room.renewRespond', { roomId: this.data.roomId, accept });
      toast.show(out.status === 'passed' ? '房间已续期' : out.status === 'failed' ? '续期未通过，房间将在到期后 1 小时内自动解散' : '已提交续期确认');
      await store.refresh();
    } catch (e) {
      toast.error(e);
      this.rearmModal('renew');
    }
  },

  // ── 房号 / 分享 / 退出
  copyCode() {
    const code = this.data.room && this.data.room.code;
    if (!code) return;
    wx.setClipboardData({ data: String(code), success: () => toast.show('房间号已复制') });
  },

  async showQr() {
    this.setData({ qrVisible: true });
    if (this.data.qrFileID || this._qrLoading) return;
    this._qrLoading = true;
    try {
      const out = await api.call('room.qrcode', { roomId: this.data.roomId });
      if (out && out.available && out.fileID) this.setData({ qrFileID: out.fileID });
    } catch (e) {
      // 未发布 / 无 openapi 权限：回退房号卡
    } finally {
      this._qrLoading = false;
    }
  },

  closeQr() {
    this.setData({ qrVisible: false });
  },

  showShare() {
    if (this.data.result) this.setData({ shareVisible: true });
    else this.setData({ qrVisible: true });
  },

  closeShare() {
    this.setData({ shareVisible: false });
  },

  toggleShareAnonymous(e) {
    this.setData({ shareAnonymous: !!e.detail.value });
  },

  openPoster() {
    const data = this.buildPosterData();
    if (!data) {
      toast.show('结算结果加载中，请稍后');
      return;
    }
    this.setData({ shareVisible: false, posterVisible: true, posterData: data });
  },

  closePoster() {
    this.setData({ posterVisible: false });
  },

  onPosterSaved() {
    toast.show('海报已保存');
  },

  onPosterFailed(e) {
    toast.show((e.detail && e.detail.message) || '海报生成失败，请重试');
  },

  goHistory() {
    wx.navigateTo({ url: `/pages/history/history?roomId=${this.data.roomId}` });
  },

  async onBack() {
    const room = this.data.room;
    if (room && room.status !== 'settled') {
      const ok = await this.askConfirm({
        title: '离开房间？',
        content: '离开不退出成员身份，房号与净分保留，可随时回来。',
        confirmText: '确认',
        cancelText: '继续记账'
      });
      if (!ok) return;
    }
    presence.stop(true);
    wx.navigateBack({ fail: () => wx.reLaunch({ url: '/pages/home/home' }) });
  },

  async exitRoom() {
    const room = this.data.room || {};
    const activeCount = (this.data.members || []).filter((m) => m.state === 'active').length;
    const sole = activeCount <= 1 && room.status !== 'settled';
    const ok = await this.askConfirm({
      title: '退出房间？',
      content: sole
        ? '你是房间最后一名玩家，退出后房间将自动解散，数据不可恢复。确认退出？'
        : '退出后净分保留，但会取消你待确认的收取与本次对账输入。',
      confirmText: sole ? '退出并解散' : '确认',
      danger: true
    });
    if (!ok) return;
    try {
      const out = await api.call('room.exit', { roomId: this.data.roomId });
      presence.stop(false);
      toast.show(out && out.dissolved ? '房间已解散' : '已退出房间');
      setTimeout(() => wx.reLaunch({ url: '/pages/home/home' }), 500);
    } catch (e) {
      toast.error(e);
    }
  },

  openNotice() {
    wx.navigateTo({ url: '/pages/disclaimer/disclaimer?mode=read' });
  },

  closeUnbalanced() {
    this.setData({ unbalancedVisible: false });
  },

  payerConfirm() {
    this.respondPayer(true);
  },
  payerReject() {
    this.respondPayer(false);
  },
  revokeAgree() {
    this.respondRevoke(true);
  },
  revokeReject() {
    this.respondRevoke(false);
  },
  settleAgree() {
    this.respondSettle(true);
  },
  settleReject() {
    this.respondSettle(false);
  },
  voteAgree() {
    this.respondVote(true);
  },
  voteReject() {
    this.respondVote(false);
  },
  renewAgree() {
    this.respondRenew(true);
  },
  renewReject() {
    this.respondRenew(false);
  },

  finish() {
    presence.stop(false);
    wx.reLaunch({ url: '/pages/home/home' });
  },

  noop() {},

  onShareAppMessage() {
    const room = this.data.room;
    const tokens = this.data.shareTokens;
    const token = tokens ? (this.data.shareAnonymous ? tokens.anonymous : tokens.named) : null;
    if (this.data.result && token) {
      return { title: '小牌本 · 结算报表', path: `/pages/history/history?t=${token}` };
    }
    if (room) {
      return { title: `一起记账：房间 ${room.code}`, path: `/pages/launch/launch?code=${room.code}` };
    }
    return { title: '小牌本 · 简约打牌记账', path: '/pages/launch/launch' };
  }
});
