/* Toast 与错误提示：优先使用服务端 msg（PRD 第八章） */
'use strict';

const FALLBACK = {
  ERR_INVALID_PARAM: '参数有误，请重试',
  ERR_UNKNOWN_ACTION: '操作不支持',
  ERR_NO_AUTH: '登录已失效，请重新进入',
  ERR_RATE_LIMITED: '操作太频繁，请稍后再试',
  ERR_INTERNAL: '服务开小差了，请重试',
  ERR_ROOM_NOT_FOUND: '房间不存在，请核对房间号',
  ERR_ROOM_DISBANDED: '房间不存在或已解散',
  ERR_ROOM_SETTLED: '房间已结算，不可记账',
  ERR_ROOM_FULL: '房间已满员',
  ERR_ROOM_LOCKED: '房间当前不可操作',
  ERR_ROOM_NOT_JOINABLE: '该房间已结算',
  ERR_NOT_MEMBER: '你不在该房间',
  ERR_NEED_6_DIGITS: '请输入 6 位房间号',
  ERR_PRICE_REQUIRED: '请输入每分对应金额',
  ERR_PRICE_FORMAT: '金额格式不正确',
  ERR_AMOUNT_REQUIRED: '请输入积分',
  ERR_AMOUNT_RANGE: '积分需不超过 999999',
  ERR_TARGET_REQUIRED: '请选择对方',
  ERR_TARGET_LEFT: '对方已离开房间，不可选择',
  ERR_BATCH_ALREADY_INPUT: '本次对账你已输入，可修改或撤回后重填',
  ERR_BATCH_NOT_FOUND: '本次对账已结束',
  ERR_BATCH_NOT_COLLECTING: '当前对账已结束',
  ERR_BATCH_STALE: '对账已结束，请刷新',
  ERR_PENDING_CHARGE: '有待确认收取，请先处理',
  ERR_PENDING_REVOKE: '有撤回请求待确认，请先处理',
  ERR_PENDING_BATCH: '请先完成本次对账',
  ERR_PENDING_SETTLE: '已有结算请求待确认',
  ERR_PENDING_DISSOLVE: '解散投票进行中',
  ERR_SETTLE_NEED_2: '至少需要 2 位玩家才能结算',
  ERR_REVOKE_NOT_LATEST: '只能撤回最近一笔已生效计分',
  ERR_REVOKE_PENDING: '该笔已有撤回请求待确认',
  ERR_REVOKE_TARGET_LEFT: '相关玩家已离开房间，无法撤回',
  ERR_DISSOLVE_NOT_OWNER: '仅房主可解散房间',
  ERR_HISTORY_EXPIRED: '明细已过期（仅保留 7 天）',
  ERR_NOT_PARTICIPANT: '无权查看该房间历史',
  ERR_INVARIANT_BROKEN: '数据校验异常，请重试',
  ERR_STATE_DRIFT: '房间状态异常，请刷新',
  ERR_ALREADY_SETTLED: '该房间已结算',
  ERR_PROFILE_NICK_EMPTY: '请输入昵称',
  ERR_PROFILE_NICK_LONG: '昵称最多 16 个字符',
  ERR_PROFILE_NICK_INVALID: '昵称包含不允许的内容',
  ERR_NOTICE_OUTDATED: '请先阅读并同意最新用户须知',
  ERR_SHARE_INVALID: '报表链接无效或已过期'
};

function show(title, icon) {
  wx.showToast({
    title: String(title || ''),
    icon: icon || 'none',
    duration: 1900,
    mask: false
  });
}

function success(title) {
  show(title || '操作成功', 'success');
}

function error(e) {
  let msg = '';
  if (e && e.msg) msg = e.msg;
  else if (e && e.code && FALLBACK[e.code]) msg = FALLBACK[e.code];
  else if (e && e.message) msg = e.message;
  else if (typeof e === 'string') msg = e;
  show(msg || '操作失败，请重试');
}

function loading(title) {
  wx.showLoading({ title: title || '加载中', mask: true });
}

function hideLoading() {
  try {
    wx.hideLoading();
  } catch (e) {
    // ignore
  }
}

module.exports = { FALLBACK, show, success, error, loading, hideLoading };
