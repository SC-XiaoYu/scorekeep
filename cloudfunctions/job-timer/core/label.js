/* AUTO-GENERATED from packages/core/src/label.js — DO NOT EDIT */
/* 状态 → 文案/色调（ADR-09：房间只存 5 个真状态，标签派生）
 * tone: brand(绿) | warn(黄) | muted(灰) | danger(红)
 */
'use strict';

const C = require('./constants');
const { formatScore } = require('./money');
const revokeCore = require('./revoke');
const time = require('./time');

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

/**
 * 记录行状态（S3：优先级 撤回待确认 > 批次态 > 存储态）
 * 缺口 A：账平/待对账不得覆盖派生态「撤回待确认」，否则撤回期间用户看不到待确认。
 * @param {object} record
 * @param {{batch?:object, revokePending?:boolean}} [opts] batch 为记录所属批次（可空）
 * @returns {{text:string,tone:string,strike:boolean,counted:boolean,derived:string}}
 */
function recordRowStatus(record, opts) {
  const o = opts || {};
  const r = record || {};
  if (o.revokePending) return recordStatusMeta(r.status, true);
  const batch = o.batch;
  if (batch && r.status === RECORD_STATUS.EFFECTIVE && batch.status === C.BATCH_STATUS.BALANCED) {
    return { text: '账平', tone: 'muted', strike: false, counted: true, derived: 'batch_balanced' };
  }
  if (batch && (batch.status === C.BATCH_STATUS.COLLECTING || batch.status === C.BATCH_STATUS.RECONCILING)) {
    return { text: '待对账', tone: 'warn', strike: false, counted: false, derived: 'batch_pending' };
  }
  return recordStatusMeta(r.status, false);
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

/**
 * 回退量汇总：pos = Σ正 delta，neg = Σ|负 delta|（delta 为回退方向，pos === neg 表示净分守恒）。
 * 金额口径 = Math.max(pos, neg)：账平批次 / 指定收付两者相等（= 原 Σ正 delta，即 creditTotal），
 * 单笔「不指定收付」只有一侧有回退量，取绝对值侧即可，不会恒为 0（同一请求三种金额展示一致）。
 */
function deltaTotals(list) {
  let pos = 0;
  let neg = 0;
  for (const x of list || []) {
    const d = Number((x && x.delta) || 0);
    if (d > 0) pos += d;
    else if (d < 0) neg -= d;
  }
  return { pos, neg };
}

/**
 * 撤回影响范围汇总（S3 组头次行）：只给人数 / 整数分 / 时间，禁止元与货币符号。
 * 人数取 affected（delta 非零）条数；金额优先 unitAmount（后端口径 max(Σ正, Σ|负|)），
 * 缺失时按回退量 delta 退化计算，仍不可用则省略金额段（绝不输出 NaN / undefined）。
 * @param {object} scope pending.revoke 或 {affected, unitAmount, unitAt, timeText}
 * @param {{now?:number}} [opts] now 为毫秒基准（跨日补 MM-DD）
 * @returns {{people:number,amount:number,timeText:string,text:string}}
 */
function revokeScopeSummary(scope, opts) {
  const o = opts || {};
  const s = scope || {};
  const affected = (Array.isArray(s.affected) ? s.affected : []).filter((x) => x && x.openid && Number(x.delta));
  const people = affected.length;
  let amount = s.unitAmount === undefined || s.unitAmount === null ? NaN : Number(s.unitAmount);
  if (!isFinite(amount) || amount < 0) {
    const totals = deltaTotals(affected);
    const pick = Math.max(totals.pos, totals.neg);
    amount = pick > 0 ? pick : -1;
  }
  if (amount >= 0) amount = Math.round(amount);
  const at = Number(s.unitAt) || 0;
  const timeText = String(s.timeText || '').trim() || (at > 0 ? time.recordTimeText(at, o.now || time.now()) : '');
  const parts = ['撤回待确认'];
  if (people > 0) parts.push(`影响 ${people} 人`);
  if (amount >= 0) parts.push(`合计 ${amount} 分`);
  if (timeText) parts.push(timeText);
  return { people, amount: amount >= 0 ? amount : 0, timeText, text: parts.join(' · ') };
}

/**
 * 批次组头元数据（S3）：标题 / 色调 / 影响范围行 / 全批已撤回（PRD 4.8.4）
 * 优先级：全批 revoked > 批次存储态；撤回影响行仅在 pending 指向本批时由调用方注入。
 * @param {object} batch
 * @param {{revokeScope?:object, allRevoked?:boolean, now?:number}} [opts]
 * @returns {{title:string,tone:string,derived:string,allRevoked:boolean,
 *   creditTotal:number,debitTotal:number,diff:number,closeTrigger:string|null,
 *   revokePeople:number,revokeAmount:number,revokeLine:string}}
 */
function recordGroupMeta(batch, opts) {
  const o = opts || {};
  const b = batch || {};
  const allRevoked = !!o.allRevoked;
  const scope = o.revokeScope ? revokeScopeSummary(o.revokeScope, { now: o.now }) : null;
  return {
    title: allRevoked ? '本次对账 · 已撤回' : batchHeaderText(b),
    tone: allRevoked ? 'muted' : b.status === C.BATCH_STATUS.CANCELLED ? 'danger' : 'brand',
    derived: allRevoked ? 'all_revoked' : b.status || '',
    allRevoked,
    creditTotal: Number(b.creditTotal) || 0,
    debitTotal: Number(b.debitTotal) || 0,
    diff: Number(b.diff) || 0,
    closeTrigger: b.closeTrigger || null,
    revokePeople: scope ? scope.people : 0,
    revokeAmount: scope ? scope.amount : 0,
    revokeLine: scope ? scope.text : ''
  };
}

/** 玩家净分文案 */
function scoreText(netScore) {
  return formatScore(netScore);
}

const REVOKE_TYPE_TEXT = {
  [RECORD_TYPE.PAY]: '指定支付',
  [RECORD_TYPE.CHARGE]: '指定收取',
  [RECORD_TYPE.UNSPECIFIED]: '不指定收付'
};

/**
 * 撤回单位展示（结构化 + 拼好文本；撤回弹窗/确认页共用）
 * 金额口径：只给汇总「X 分」——整数分，禁止出现元/¥/$；unitAmount = max(Σ正回退量, Σ|负回退量|)。
 *   账平批次 / 指定收付两者相等（= Σ正回退量 = 批次 creditTotal）；单笔自报「不指定收付」
 *   只有一侧有回退量，取绝对值侧 —— 保证与发起侧 record.amount、后端 pending.revoke.unitAmount
 *   三种展示口径一致（不得展示 Σdelta，恒为 0）。
 * 时间口径：整批取 batch.closedAt || batch.createdAt；单笔取 record.effectiveAt || record.createdAt。
 *   unitAt 统一为毫秒时间戳（number），timeText 为上海时区 HH:mm（跨日补 MM-DD 交给调用方）。
 * @param {object} unit revoke.latestUnit 的结果
 * @param {{batch?:object, now?:number}} [opts] batch 由调用方注入（整批撤回的批次文档）
 * @returns {{typeText,countText,timeText,amountText,unitAt:number,unitAmount:number,text:string}}
 */
function revokeUnitLabel(unit, opts) {
  const o = opts || {};
  const empty = { typeText: '', countText: '', timeText: '', amountText: '', unitAt: 0, unitAmount: 0, text: '' };
  if (!unit) return empty;
  const records = ((unit.records || [])).filter((r) => r.status === RECORD_STATUS.EFFECTIVE);
  if (!records.length) return empty;
  const affected = revokeCore.affectedPlayers(unit);
  const totals = deltaTotals(affected);
  const unitAmount = Math.max(totals.pos, totals.neg);

  const isBatch = unit.type === 'batch';
  const typeText = isBatch ? '本次对账' : REVOKE_TYPE_TEXT[(records[0] || {}).type] || '';
  const countText = `${records.length} 笔`;

  let unitAt = 0;
  if (isBatch) {
    const b = o.batch;
    unitAt = Number((b && (b.closedAt || b.createdAt)) || 0);
  } else {
    const r = records[0] || {};
    unitAt = Number(r.effectiveAt || r.createdAt || o.now || 0);
  }
  const timeText = unitAt ? time.hhmm(unitAt) : '';
  const amountText = `${unitAmount} 分`;

  const parts = [typeText];
  if (isBatch) parts.push(countText);
  if (timeText) parts.push(timeText);
  parts.push(isBatch ? `合计 ${amountText}` : amountText);
  return { typeText, countText, timeText, amountText, unitAt, unitAmount, text: parts.join(' · ') };
}

/**
 * 撤回对象文案：整批「本批对账」；单笔优先取 unitLabel 首段（指定支付/指定收取/不指定收付）
 * @param {object} p revokeCopy 入参
 * @param {string} unitLabel 兼容存量的拼好文本
 */
function revokeUnitTypeText(p, unitLabel) {
  const explicit = String((p && p.typeText) || '').trim();
  if (explicit) return explicit;
  if (p && p.targetType === 'batch') return '本批对账';
  const first = String(unitLabel || '').split(' · ')[0].trim();
  // 首段必须是纯类型文案（无数字），否则视为不可用（避免把金额/时间当类型）
  if (first && first.length <= 6 && !/[0-9]/.test(first)) return first;
  return '这笔计分';
}

/**
 * 撤回文案三段式（S2）：对象 / 汇总 / 确认进度
 * 口径（用户裁决）：金额只给汇总「共 N 笔 · 合计 X 分 · 影响 M 人」，不逐人展开；
 *   只用整数「分」，不出现元 / ¥ / $；确认对象由后端 requiredOpenids 决定，此处只展示进度。
 * 兼容存量：pending.revoke 缺 unitAt / unitAmount / affected / targetIds 任一 → fallback=true，
 *   退回「{发起人} 申请撤回「{unitLabel}」，是否同意？」单行文案，绝不输出 undefined / NaN。
 * @param {object} input
 *   {initiatorName?, typeText?, targetType?, targetIds?, unitAt?, unitAmount?,
 *    affected?:Array<{openid,delta}>, approvedOpenids?, requiredOpenids?, unitLabel?}
 *   initiatorName 省略时生成「发起/核对」语境的对象行（发起撤回的二次确认用）
 * @param {{now?:number, timeText?:string}} [opts] now 为毫秒基准（跨日补 MM-DD）；timeText 直接指定（页面已有预格式化文本）
 * @returns {{fallback:boolean,intro:string,summary:string,progress:string,lines:string[],
 *   contentText:string,text:string,count:number,amount:number,people:number,timeText:string,typeText:string}}
 */
function revokeCopy(input, opts) {
  const p = input || {};
  const o = opts || {};
  const initiatorName = String(p.initiatorName == null ? '' : p.initiatorName).trim();
  const unitLabel = String(p.unitLabel == null ? '' : p.unitLabel).trim();
  const targetIds = Array.isArray(p.targetIds) ? p.targetIds : null;
  const affected = Array.isArray(p.affected) ? p.affected : null;
  const required = Array.isArray(p.requiredOpenids) ? p.requiredOpenids : [];
  const approved = Array.isArray(p.approvedOpenids) ? p.approvedOpenids : [];
  const count = targetIds ? targetIds.length : 0;
  const people = affected ? affected.length : 0;
  const rawAmount = p.unitAmount === undefined || p.unitAmount === null ? NaN : Number(p.unitAmount);
  const amount = isFinite(rawAmount) && rawAmount >= 0 ? Math.round(rawAmount) : -1;
  const at = Number(p.unitAt) || 0;
  const timeText = String(o.timeText || '').trim() || (at > 0 ? time.recordTimeText(at, o.now || time.now()) : '');
  const typeText = revokeUnitTypeText(p, unitLabel);

  const structured = !!timeText && count > 0 && people > 0 && amount >= 0;
  if (!structured) {
    const subject = unitLabel || (timeText ? `${typeText}（${timeText}）` : typeText);
    const intro = initiatorName
      ? `${initiatorName} 申请撤回「${subject}」，是否同意？`
      : `${subject}：撤回后净分将回退，是否确认？`;
    return {
      fallback: true,
      intro,
      summary: '',
      progress: '',
      lines: [intro],
      contentText: intro,
      text: intro,
      count,
      amount: 0,
      people,
      timeText,
      typeText
    };
  }

  const intro = initiatorName ? `${initiatorName} 申请撤回 ${typeText}（${timeText}）` : `${typeText}（${timeText}）`;
  const summary = `共 ${count} 笔 · 合计 ${amount} 分 · 影响 ${people} 人`;
  const progress = required.length ? `已同意 ${approved.length}/${required.length}，是否同意？` : '是否同意？';
  const lines = [intro, summary, progress];
  return {
    fallback: false,
    intro,
    summary,
    progress,
    lines,
    contentText: `${intro}\n${summary}`,
    text: lines.join('\n'),
    count,
    amount,
    people,
    timeText,
    typeText
  };
}

/**
 * 撤回影响明细行（名字由调用方注入，保持纯函数）
 * 正负号统一用 ASCII '+' / '-'（全项目统一：避免 U+2212 在等宽字体/复制粘贴时与 '-' 不一致）。
 * @param {Array<{openid?:string,name?:string,delta:number}>} scope affectedPlayers 结果 + name
 * @returns {string[]} 例如 ['小A +30', '小B -20']
 */
function revokeScopeLines(scope) {
  return (scope || []).map((item) => {
    const delta = Number((item && item.delta) || 0);
    const name = (item && (item.name || item.openid)) || '';
    if (!delta) return `${name} 0`;
    return `${name} ${delta > 0 ? '+' : '-'}${Math.abs(delta)}`;
  });
}

/**
 * 我在撤回影响范围内的回退量（S3 单行标注）：仅在 affected 含我且 delta 非零时给文案。
 * 正负号与后端 delta 一致（回退方向），例：「我 +10」/「我 -12」。
 * @param {Array<{openid:string,delta:number}>} affected pending.revoke.affected
 * @param {string} meOpenid
 * @returns {string} 空串表示不标注
 */
function revokeMineText(affected, meOpenid) {
  const list = Array.isArray(affected) ? affected : [];
  const hit = list.find((x) => x && x.openid === meOpenid && Number(x.delta));
  const delta = hit ? Number(hit.delta) : 0;
  if (!delta) return '';
  return `我 ${delta > 0 ? '+' : '-'}${Math.abs(delta)}`;
}

module.exports = {
  roomLabels,
  settleModeText,
  recordStatusMeta,
  RECORD_STATUS_META,
  recordRowStatus,
  recordMainText,
  batchHeaderText,
  recordGroupMeta,
  revokeScopeSummary,
  scoreText,
  revokeUnitLabel,
  revokeCopy,
  revokeScopeLines,
  revokeMineText
};
