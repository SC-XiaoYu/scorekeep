/* AUTO-GENERATED from packages/core/src/constants.js — DO NOT EDIT */
/* 小牌本 · 业务常量（唯一来源；同步到小程序与云函数 core/）
 * 数值口径见开发文档 附录A / PRD 4.7.x
 */
'use strict';

// ── 时间窗口（毫秒）
const BATCH_WINDOW_MS = 30000;            // 对账收集窗口 PRD 4.7.1
const BATCH_MIN_SUBMITTERS = 2;           // 自动对账门槛②（PRD 4.7.3）
const BATCH_TIMER_GRACE_MS = 2000;        // 定时兜底容差
const REVOKE_TIMEOUT_MS = 600000;         // 撤回 10 分钟 D-02
const DISSOLVE_VOTE_MS = 300000;          // 解散投票 5 分钟 PRD 4.11.2
const DISSOLVE_COOLDOWN_MS = 1800000;     // 解散失败冷却 30 分钟
const ROOM_TTL_MS = 86400000;             // 房间有效期 24h（每次续期通过后重新计时：续期时刻 + 24h）
const RENEW_WINDOW_MS = 1800000;          // 续期确认 30 分钟
const HARD_EXPIRE_GRACE_MS = 3600000;     // 到期后强制解散宽限 1h（hardExpiresAt = expiresAt + 1h）
const SETTLE_TIMEOUT_MS = 86400000;       // 结算 24h 超时
const SETTLE_FORCE_DELETE_MS = 259200000; // 结算 72h 强删
const HISTORY_TTL_MS = 604800000;         // 逐笔快照 7 天
const TOMBSTONE_MS = 2592000000;          // 解散后保留 30 天
const OP_LOG_TTL_MS = 604800000;          // 操作日志 7 天
const ONLINE_TTL_MS = 90000;              // 在线判定 D-04
const HEARTBEAT_ROOM_MS = 25000;          // 收集期心跳
const HEARTBEAT_IDLE_MS = 60000;          // 平时心跳
const SYNC_POLL_MS = 5000;                // 降级轮询
const OPTIMISTIC_TIMEOUT_MS = 10000;      // 乐观更新回滚
const TZ_OFFSET_MS = 28800000;            // Asia/Shanghai 固定 +08:00

// ── 业务上限
const MAX_MEMBERS = 50;                   // 含已离场 D-05
const MAX_AMOUNT = 999999;                // 单笔积分 D-16
const MIN_UNIT_PRICE_CENTS = 1;           // 每分最小 0.01 元
const MAX_PRICE_CENTS = 99999999;         // 每分最大 99,999,999 分（≈100万元/分）D-08
const MAX_PENDING_CHARGES = 20;           // 待确认收取上限 D-09
const MAX_RECORDS_SOFT = 5000;            // 记录软上限 D-19
const RECORD_PAGE_SIZE = 50;
const RECORD_PAGE_MAX = 100;
const TX_MAX_OPS = 30;
const APPLY_CHUNK = 10;
const NOTICE_VERSION = 2;                 // D-20；V2：24h 有效，到期后 1h 无人续期自动解散（正文变更须提版本）
const SHARE_TOKEN_TTL_MS = HISTORY_TTL_MS;

// ── 房间状态
const ROOM_STATUS = {
  PLAYING: 'playing',
  SETTLING: 'settling',
  SETTLED: 'settled',
  DISSOLVING: 'dissolving',
  CLOSED: 'closed'
};

// ── 结算方式
const SETTLE_MODE = { SCORE: 'score', MONEY: 'money' };

// ── 记录类型 / 状态
const RECORD_TYPE = { PAY: 'pay', CHARGE: 'charge', UNSPECIFIED: 'unspecified' };
const RECORD_STATUS = {
  PENDING_CONFIRM: 'pending_confirm',
  PENDING_RECONCILE: 'pending_reconcile',
  EFFECTIVE: 'effective',
  REJECTED: 'rejected',
  CANCELLED: 'cancelled',
  UNBALANCED_CANCELLED: 'unbalanced_cancelled',
  REVOKED: 'revoked'
};

const DIRECTION = { CREDIT: 'credit', DEBIT: 'debit' };

const BATCH_STATUS = {
  COLLECTING: 'collecting',
  RECONCILING: 'reconciling',
  BALANCED: 'balanced',
  CANCELLED: 'cancelled'
};

const MEMBER_STATE = { ACTIVE: 'active', LEFT: 'left' };

const CANCEL_REASON = {
  USER_CANCEL: 'user_cancel',
  PAYER_REJECT: 'payer_reject',
  LEFT_ROOM: 'left_room',
  REINPUT: 'reinput',
  UNBALANCED: 'unbalanced',
  NO_WIN: 'no_win',
  EMPTY_BATCH: 'empty_batch',
  FORCE_CLEANUP: 'force_cleanup'
};

const DISBAND_REASON = {
  OWNER_UNSETTLED: 'owner_unsettled',
  OWNER_SETTLED: 'owner_settled',
  FORCE_EXPIRED: 'force_expired',         // 到期 + 1h 宽限后强制解散（新规则；替代原 force_48h/auto_no_online）
  SETTLE_TIMEOUT_72H: 'settle_timeout_72h',
  CLEANUP: 'cleanup',
  ALL_LEFT: 'all_left'
};

// ── 常量集合导出（云函数与小程序共用）
module.exports = {
  BATCH_WINDOW_MS,
  BATCH_MIN_SUBMITTERS,
  BATCH_TIMER_GRACE_MS,
  REVOKE_TIMEOUT_MS,
  DISSOLVE_VOTE_MS,
  DISSOLVE_COOLDOWN_MS,
  ROOM_TTL_MS,
  RENEW_WINDOW_MS,
  HARD_EXPIRE_GRACE_MS,
  SETTLE_TIMEOUT_MS,
  SETTLE_FORCE_DELETE_MS,
  HISTORY_TTL_MS,
  TOMBSTONE_MS,
  OP_LOG_TTL_MS,
  ONLINE_TTL_MS,
  HEARTBEAT_ROOM_MS,
  HEARTBEAT_IDLE_MS,
  SYNC_POLL_MS,
  OPTIMISTIC_TIMEOUT_MS,
  TZ_OFFSET_MS,
  MAX_MEMBERS,
  MAX_AMOUNT,
  MIN_UNIT_PRICE_CENTS,
  MAX_PRICE_CENTS,
  MAX_PENDING_CHARGES,
  MAX_RECORDS_SOFT,
  RECORD_PAGE_SIZE,
  RECORD_PAGE_MAX,
  TX_MAX_OPS,
  APPLY_CHUNK,
  NOTICE_VERSION,
  SHARE_TOKEN_TTL_MS,
  ROOM_STATUS,
  SETTLE_MODE,
  RECORD_TYPE,
  RECORD_STATUS,
  DIRECTION,
  BATCH_STATUS,
  MEMBER_STATE,
  CANCEL_REASON,
  DISBAND_REASON,
  // 允许按时长排序/展示的窗口
  WINDOWS: {
    batch: BATCH_WINDOW_MS,
    revoke: REVOKE_TIMEOUT_MS,
    dissolveVote: DISSOLVE_VOTE_MS,
    dissolveCooldown: DISSOLVE_COOLDOWN_MS,
    renew: RENEW_WINDOW_MS
  }
};
