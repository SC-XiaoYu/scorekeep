/* AUTO-GENERATED from packages/core/src/label.js — DO NOT EDIT */
/* 状态 → 文案/色调（ADR-09：房间只存 5 个真状态，标签派生）
 * tone: brand(绿) | warn(黄) | muted(灰) | danger(红)
 */
'use strict';

const C = require('./constants');
const { formatScore } = require('./money');

const { ROOM_STATUS, RECORD_STATUS, RECORD_TYPE, SETTLE_MODE, DIRECTION } = C;

/**
 * 房号卡标签（优先级：解散投票 > 结算中 > 已结算 > 对账中 > 冷却 > 进行中，L1-17）
 * @param {object} room
 * @param {object} [opts] { hasActiveBatch, cooldownRemainMs }
 * @returns {Array<{key,text,tone}>}
 */
function roomLabels(room, opts) {
  const o = opts || {};
  if (!room) return [];
  const labels = [];
  if (room.isDeleted || room.status === ROOM_STATUS.CLOSED) {
    labels.push({ key: 'closed', text: '已解散', tone: 'muted' });
    return labels;
  }
  if (room.status === ROOM_STATUS.DISSOLVING) {
    labels.push({ key: 'dissolving', text: '解散投票中', tone: 'warn' });
  } else if (room.status === ROOM_STATUS.SETTLING) {
    labels.push({ key: 'settling', text: '结算中', tone: 'warn' });
  } else if (room.status === ROOM_STATUS.SETTLED) {
    labels.push({ key: 'settled', text: '已结算', tone: 'muted' });
  } else if (o.hasActiveBatch) {
    labels.push({ key: 'batch', text: '对账中', tone: 'warn' });
  } else if (room.ownerDissolveCooldownUntil && room.ownerDissolveCooldownUntil > (o.now || Date.now())) {
    labels.push({ key: 'cooldown', text: '解散冷却中', tone: 'muted' });
  } else {
    labels.push({ key: 'playing', text: '进行中', tone: 'brand' });
  }
  return labels;
}

/** 结算方式标签 */
function settleModeText(room) {
  if (!room) return '';
  if (room.settleMode === SETTLE_MODE.MONEY) {
    const { formatPrice } = require('./money');
    return `按分换算 · ${formatPrice(room.unitPriceCents)} 元/分`;
  }
  return '只记分';
}

/** 记录状态展示元数据 */
const RECORD_STATUS_META = {
  [RECORD_STATUS.PENDING_CONFIRM]: { text: '待确认', tone: 'warn', strike: false, counted: false },
  [RECORD_STATUS.PENDING_RECONCILE]: { text: '待对账', tone: 'warn', strike: false, counted: false },
  [RECORD_STATUS.EFFECTIVE]: { text: '已生效', tone: 'muted', strike: false, counted: true },
  [RECORD_STATUS.REJECTED]: { text: '已拒绝', tone: 'muted', strike: true, counted: false },
  [RECORD_STATUS.CANCELLED]: { text: '已取消', tone: 'muted', strike: true, counted: false },
  [RECORD_STATUS.UNBALANCED_CANCELLED]: { text: '账不平已撤销', tone: 'danger', strike: true, counted: false },
  [RECORD_STATUS.REVOKED]: { text: '已撤回', tone: 'muted', strike: true, counted: false }
};

/**
 * @param {string} status 存储态
 * @param {boolean} [revokePending] 派生态（D-22）
 */
function recordStatusMeta(status, revokePending) {
  if (revokePending) return { text: '撤回待确认', tone: 'warn', strike: false, counted: true, derived: 'revoke_pending' };
  return RECORD_STATUS_META[status] || { text: status, tone: 'muted', strike: false, counted: false };
}

/** 记录主文案（PRD 4.5.3 / 7.4.4） */
function recordMainText(record, meOpenid, nameOf) {
  if (!record) return '';
  const name = (openid) => (openid === meOpenid ? '我' : nameOf(openid));
  const amount = Number(record.amount) || 0;
  switch (record.type) {
    case RECORD_TYPE.PAY:
      return `${name(record.fromOpenid)} 付 ${name(record.toOpenid)} ${amount} 分`;
    case RECORD_TYPE.CHARGE:
      return `${name(record.toOpenid)} 收 ${name(record.fromOpenid)} ${amount} 分`;
    case RECORD_TYPE.UNSPECIFIED:
      return `${name(record.creatorOpenid)} ${record.direction === DIRECTION.CREDIT ? '应收' : '应付'} ${amount} 分`;
    default:
      return '';
  }
}

/** 批次组头文案 */
function batchHeaderText(batch) {
  if (!batch) return '';
  if (batch.status === C.BATCH_STATUS.BALANCED) return '本次对账 · 账平';
  if (batch.status === C.BATCH_STATUS.CANCELLED) {
    return batch.closeTrigger === 'reinput' ? '本次对账 · 已重新输入' : '本次对账 · 账不平已撤销';
  }
  if (batch.status === C.BATCH_STATUS.RECONCILING) return '本次对账 · 对账中';
  return '本次对账 · 收集中';
}

/** 玩家净分文案 */
function scoreText(netScore) {
  return formatScore(netScore);
}

module.exports = {
  roomLabels,
  settleModeText,
  recordStatusMeta,
  RECORD_STATUS_META,
  recordMainText,
  batchHeaderText,
  scoreText
};
