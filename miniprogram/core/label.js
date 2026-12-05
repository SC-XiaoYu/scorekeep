/* AUTO-GENERATED from packages/core/src/label.js — DO NOT EDIT */
/* 状态 → 文案/色调（ADR-09：房间只存 5 个真状态，标签派生）
 * tone: brand(绿) | warn(黄) | muted(灰) | danger(红)
 */
'use strict';

const C = require('./constants');
const { amountCents, formatScore, formatYuan } = require('./money');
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

/**
 * 明细尾注时刻统一为 HH:mm（F2，用户裁决「统一尾注」）：
 * 调用方可能传入「HH:mm」，也可能传入时间工具的「MM-DD HH:mm」（跨日补日期），
 * 这里只保留时刻部分，保证尾注恒为「HH:mm · 状态」；行标题第二行 metaText 不走这里（保持 format.timeText 现状）。
 * @param {string} value
 * @returns {string}
 */
function noteTimeText(value) {
  return String(value == null ? '' : value)
    .trim()
    .replace(/^(?:\d{4}-)?\d{2}-\d{2}\s+/, '');
}

/**
 * 记录行展开明细（结构化，WXML 直接遍历；金额只用「分」，无 ¥/$/元）
 * 两类形态：
 *  - 不指定收付（批内）：申报 → 来源/去向（同批 matchings 汇总成一行，「· 」连接）→ 尾注；
 *  - 指定支付/收取（无论是否在批次内）：指定（付款人 → 收款人）→ 双方申报一致 → 尾注。
 * 元素结构 {label, text, tone?}：有 label 行渲染「胶囊 label + 灰字 text」，
 * tone === 'note' 的行渲染 tiny 灰字（不套胶囊）；尾注恒为「HH:mm · 状态」——
 * 时刻只取 HH:mm（跨日也不拼 MM-DD，用户裁决「统一尾注」，避免与同卡第二行格式漂移），
 * 生效记录取「已生效」，失效记录取存储态文案（如「已撤回」），避免与标题行自相矛盾。
 * 「双方申报一致」只在该笔已生效时输出：指定收取（charge）由收款方发起、付款人确认后才生效，
 * 待确认/已拒绝/已取消/已撤回时输出对应的过程文案（评审 F1）。
 * @param {object} record
 * @param {{batch?:object, meOpenid?:string, nameOf?:Function, timeText?:string}} [opts]
 *   batch 为记录所属批次（取 matchings 汇总来源/去向）；nameOf(openid) → 昵称；
 *   timeText 可为「HH:mm」或时间工具的「MM-DD HH:mm」（尾注内部统一归一为 HH:mm）
 * @returns {Array<{label?:string, text:string, tone?:string}>}
 */
function recordDetailLines(record, opts) {
  const o = opts || {};
  const r = record || {};
  const meOpenid = String(o.meOpenid || '');
  const nameOf = typeof o.nameOf === 'function' ? o.nameOf : () => '';
  const name = (openid) => (!openid ? '' : openid === meOpenid ? '我' : nameOf(openid) || '');
  const amount = Number(r.amount) || 0;
  const timeText = noteTimeText(o.timeText);
  const statusText = recordStatusMeta(r.status, false).text;
  const note = { text: timeText ? `${timeText} · ${statusText}` : statusText, tone: 'note' };
  const lines = [];

  if (r.type === RECORD_TYPE.UNSPECIFIED) {
    // 批内「不指定收付」：必须挂在批次上才有申报 → 来源/去向 的展开语义
    if (!r.batchId) return [];
    const credit = r.direction === DIRECTION.CREDIT;
    const matchings = Array.isArray((o.batch || {}).matchings) ? o.batch.matchings : [];
    const related = matchings.filter(
      (m) => m && (credit ? m.toOpenid === r.creatorOpenid : m.fromOpenid === r.creatorOpenid)
    );
    const summary = related.map((m) => `${name(credit ? m.fromOpenid : m.toOpenid)} ${Number(m.amount) || 0} 分`);
    lines.push({ label: '申报', text: `${name(r.creatorOpenid)} ${credit ? '应收' : '应付'} ${amount} 分` });
    // 汇总成一行（人数多也不换行，由 WXML 自然折行）；批次数据缺失/未配平时不出这一行
    if (summary.length) lines.push({ label: credit ? '来源' : '去向', text: summary.join(' · ') });
    lines.push(note);
    return lines;
  }

  if (r.type === RECORD_TYPE.PAY || r.type === RECORD_TYPE.CHARGE) {
    const payer = name(r.fromOpenid);
    const payee = name(r.toOpenid);
    lines.push({ label: '指定', text: `${payer} → ${payee} ${amount} 分` });
    // F1：「双方申报一致」只在该笔已生效时成立。指定支付是付款方直接记账、写入即生效，
    // 保持原口径；指定收取由收款方发起、付款人确认后才生效，未生效时按存储态给过程文案，
    // 否则会与同卡第二行 / 尾注的「待确认 / 已拒绝 / 已取消」自相矛盾。
    if (r.type === RECORD_TYPE.PAY || r.status === RECORD_STATUS.EFFECTIVE) {
      lines.push({ text: `双方申报一致：${payer} 付 ${amount} 分 · ${payee} 收 ${amount} 分`, tone: 'note' });
    } else if (r.status === RECORD_STATUS.PENDING_CONFIRM) {
      // 付款人就是我 → 第二人称；取不到付款人 → 回落「付款人」，绝不出现「待  确认」
      const confirmText = !payer
        ? '收款方已发起，待付款人确认'
        : payer === '我'
          ? '收款方已发起，待你确认'
          : `收款方已发起，待 ${payer} 确认`;
      lines.push({ text: confirmText, tone: 'note' });
    } else {
      lines.push({ text: `该笔未生效（${statusText}）`, tone: 'note' });
    }
    lines.push(note);
    return lines;
  }

  return lines;
}

/** 批次组头文案（R1 起仅保留为 statusTitle 兼容字段，组头标题改由 batchPersonMeta 给出） */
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
 * 批次内每个人的净变化（正 = 收到，负 = 支付；单位「分」）。
 * 主口径 = matchings（fromOpenid 视为支付、toOpenid 视为收到）；
 * 账不平批次（matchings 为空）或申报人未进入配平结果时，按 entries 方向补算 ——
 * 覆盖「我是该批不指定记录申报人、但没出现在 matchings 里」的场景。
 * @param {object} batch {matchings?:Array, entries?:Array}
 * @returns {Object<string, number>} openid → 净变化
 */
function batchNetByOpenid(batch) {
  const b = batch || {};
  const net = Object.create(null);
  const add = (openid, delta) => {
    if (!openid) return;
    net[openid] = (net[openid] || 0) + delta;
  };
  for (const m of Array.isArray(b.matchings) ? b.matchings : []) {
    if (!m) continue;
    const amount = Number(m.amount) || 0;
    add(m.fromOpenid, -amount);
    add(m.toOpenid, amount);
  }
  for (const e of Array.isArray(b.entries) ? b.entries : []) {
    if (!e || !e.openid) continue;
    // 已进入配平结果的人不再叠加 entries（否则账平批次会双算）
    if (Object.prototype.hasOwnProperty.call(net, e.openid)) continue;
    add(e.openid, e.direction === DIRECTION.CREDIT ? Number(e.amount) || 0 : -(Number(e.amount) || 0));
  }
  return net;
}

/**
 * 组头人称（样板 P5-2 四条规则，双端共享纯函数）
 * 1) 我在该批净变化 ≠ 0 → 人称「我」，金额 = |我的净变化|，方向按符号；
 * 2) 我无记录 / 净变化 = 0，且发起者不是「我」→ 人称 = 发起者昵称（取不到 → 「发起者」），
 *    金额 = 发起者在该批的净变化；绝不回落成「对账」或空白；
 * 3) 人称所指的人净变化 = 0 → 「{人称} 无变化」，不带金额、不带 pos/neg；
 * 4) 边界：我无变化且发起者正是「我」→ 仍是「我 无变化」（不显示昵称、不显示别人的金额）。
 * @param {object} batch {initiatorOpenid?, matchings?, entries?}
 * @param {{meOpenid?:string, nameOf?:Function}} [opts] nameOf(openid) → 昵称；返回空串表示取不到
 * @returns {{personOpenid:string,personName:string,personIsMe:boolean,initiatorOpenid:string,
 *   amount:number,noChange:boolean,amountClass:string,titlePrefix:string,titleAmount:number|null,title:string}}
 */
function batchPersonMeta(batch, opts) {
  const o = opts || {};
  const b = batch || {};
  const meOpenid = String(o.meOpenid || '');
  const nameOf = typeof o.nameOf === 'function' ? o.nameOf : () => '';
  const net = batchNetByOpenid(b);
  const initiatorOpenid = String(b.initiatorOpenid || '');
  const has = (openid) => !!openid && Object.prototype.hasOwnProperty.call(net, openid);
  const netOf = (openid) => (openid ? Number(net[openid]) || 0 : 0);
  const meNet = netOf(meOpenid);

  let personOpenid = '';
  let personName = '';
  let personIsMe = false;
  let amount = 0;
  if (meOpenid && meNet !== 0) {
    // 规则 1：我相关
    personOpenid = meOpenid;
    personName = '我';
    personIsMe = true;
    amount = meNet;
  } else if (initiatorOpenid && initiatorOpenid !== meOpenid) {
    // 规则 2：我无关 → 发起者
    personOpenid = initiatorOpenid;
    personName = String(nameOf(initiatorOpenid) || '').trim() || '发起者';
    amount = netOf(initiatorOpenid);
  } else if (initiatorOpenid) {
    // 规则 4：我无变化且发起者就是我
    personOpenid = meOpenid || initiatorOpenid;
    personName = '我';
    personIsMe = true;
    amount = meNet;
  } else if (has(meOpenid)) {
    // 发起者字段缺失（客户端批次视图未带该字段）：我有记录但净变化为 0 → 我
    personOpenid = meOpenid;
    personName = '我';
    personIsMe = true;
    amount = meNet;
  } else {
    // 规则 2 兜底：发起者取不到 → 固定「发起者」
    personOpenid = '';
    personName = '发起者';
    amount = 0;
  }

  const absAmount = Math.abs(amount);
  const noChange = absAmount === 0;
  let amountClass = '';
  let titlePrefix = `${personName} 无变化`;
  if (!noChange) {
    amountClass = amount > 0 ? 'pos' : 'neg';
    titlePrefix = `${personName} ${amount > 0 ? '收到' : '支付'} `;
  }
  const titleAmount = noChange ? null : absAmount;
  return {
    personOpenid,
    personName,
    personIsMe,
    initiatorOpenid,
    amount,
    noChange,
    amountClass,
    titlePrefix,
    titleAmount,
    title: noChange ? titlePrefix : `${titlePrefix}${absAmount} 分`
  };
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
 * 批次组头展示信息（R1：人称标题 + 时间/状态下移；S3：撤回影响范围 / 全批已撤回）
 * 标题 = 人称 + 支付/收到 + 金额（无变化时不带金额），与记录行同一套字段名；
 * 时间与状态下移到 metaText（「HH:mm · 已生效」），组头标题行不再含时间与「应收/应付」。
 * 优先级：全批 revoked > 批次存储态；撤回影响行仅在 pending 指向本批时由调用方注入。
 * @param {object} batch
 * @param {{revokeScope?:object, allRevoked?:boolean, now?:number,
 *   meOpenid?:string, nameOf?:Function, timeText?:string, statusText?:string}} [opts]
 *   meOpenid / nameOf 用于人称解析；timeText 由调用方按 closedAt || createdAt 预格式化；
 *   statusText 为组头第二行状态（常态「已生效」，可见记录非生效或撤回时由调用方给定）
 * @returns {{title:string,titlePrefix:string,titleAmount:number|null,amountClass:string,
 *   tag:string,tags:string[],metaText:string,statusText:string,timeText:string,
 *   personOpenid:string,personName:string,personIsMe:boolean,noChange:boolean,
 *   statusTitle:string,tone:string,derived:string,allRevoked:boolean,
 *   creditTotal:number,debitTotal:number,diff:number,closeTrigger:string|null,
 *   revokePeople:number,revokeAmount:number,revokeLine:string}}
 */
function recordGroupMeta(batch, opts) {
  const o = opts || {};
  const b = batch || {};
  const allRevoked = !!o.allRevoked;
  const scope = o.revokeScope ? revokeScopeSummary(o.revokeScope, { now: o.now }) : null;
  const person = batchPersonMeta(b, { meOpenid: o.meOpenid, nameOf: o.nameOf });
  const timeText = String(o.timeText || '').trim();
  const statusText = String(o.statusText || '').trim() || (allRevoked ? '已撤回' : '已生效');
  return {
    // 组头展示（与记录行同名字段）
    title: person.title,
    titlePrefix: person.titlePrefix,
    titleAmount: person.titleAmount,
    amountClass: person.amountClass,
    tag: '对账',
    tags: ['对账'],
    metaText: timeText ? `${timeText} · ${statusText}` : statusText,
    statusText,
    timeText,
    // 人称解析结果（便于 R2 做「无变化」等分支）
    personOpenid: person.personOpenid,
    personName: person.personName,
    personIsMe: person.personIsMe,
    noChange: person.noChange,
    // 兼容字段（批次状态文案 / 影响范围行）
    statusTitle: allRevoked ? '本次对账 · 已撤回' : batchHeaderText(b),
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

/** 收付流水归一：兼容房间快照 fromOpenid/toOpenid 与历史快照 from/to */
function transferOf(t) {
  if (!t) return { from: '', to: '', amount: 0 };
  return {
    from: String(t.fromOpenid || t.from || ''),
    to: String(t.toOpenid || t.to || ''),
    amount: Number(t.amount) || 0
  };
}

/**
 * settlement.result 里显式给出的当前用户流水（优先于记录推导）。
 * 支持玩家行字段 incomeScore/expenseScore（或 income/expense），
 * 也支持 result.matchings / result.flows 的配平结果（{fromOpenid,toOpenid,amount}）。
 * @returns {{income:number,expense:number}|null}
 */
function resultFlowOf(result, meOpenid) {
  const r = result || {};
  const players = Array.isArray(r.players) ? r.players : [];
  const me = meOpenid ? players.find((p) => p && p.openid === meOpenid) : null;
  if (
    me &&
    (me.incomeScore !== undefined || me.expenseScore !== undefined || me.income !== undefined || me.expense !== undefined)
  ) {
    return {
      income: Number(me.incomeScore !== undefined ? me.incomeScore : me.income) || 0,
      expense: Number(me.expenseScore !== undefined ? me.expenseScore : me.expense) || 0
    };
  }
  const list = Array.isArray(r.matchings) ? r.matchings : Array.isArray(r.flows) ? r.flows : null;
  if (!list) return null;
  let income = 0;
  let expense = 0;
  for (const t of list) {
    const x = transferOf(t);
    if (!x.amount) continue;
    if (x.to === meOpenid) income += x.amount;
    if (x.from === meOpenid) expense += x.amount;
  }
  return { income, expense };
}

/**
 * 全量口径：每位玩家的毛收入/毛支出（积分「分」）。
 * 客户端只有 50 条记录窗口，>50 笔会算少，所以后端结算必须用这个函数按全量数据落库；
 * recordsFlowOf / settlementFlow 也走同一实现（唯一口径，避免两套算法漂移）。
 * 口径：收款方 = 收入，付款方 = 支出，不做净额相抵。
 * - 指定支付/收取：fromOpenid 支出、toOpenid 收入（charge 由收款方发起，方向同）；
 * - 不指定收付：以账平批次 matchings 的 from/to 为准，同一批次只计一次；
 *   批次缺 matchings 时回退该批申报方向（credit=收入、debit=支出）；
 * - 只计 status=effective 的记录，待确认/已拒绝/已取消/已撤回/账不平撤销均不计。
 * @param {Array} records
 * @param {Array} batches
 * @returns {Object<string,{income:number,expense:number}>} openid → 毛收入/毛支出
 */
function flowsByOpenid(records, batches) {
  const out = Object.create(null);
  const add = (openid, key, amount) => {
    const openidText = String(openid || '');
    if (!openidText || !amount) return;
    const cur = out[openidText] || (out[openidText] = { income: 0, expense: 0 });
    cur[key] += amount;
  };
  const batchById = Object.create(null);
  for (const b of batches || []) {
    if (b) batchById[b._id || b.batchId || ''] = b;
  }
  const seenBatch = Object.create(null);
  for (const r of records || []) {
    if (!r || r.status !== RECORD_STATUS.EFFECTIVE) continue;
    if (r.type === RECORD_TYPE.PAY || r.type === RECORD_TYPE.CHARGE) {
      const x = transferOf(r);
      add(x.to, 'income', x.amount);
      add(x.from, 'expense', x.amount);
      continue;
    }
    if (r.type !== RECORD_TYPE.UNSPECIFIED) continue;
    const batchId = r.batchId || '';
    if (!batchId || seenBatch[batchId]) continue;
    seenBatch[batchId] = true;
    const batch = batchById[batchId];
    const matchings = batch && Array.isArray(batch.matchings) ? batch.matchings : [];
    if (matchings.length) {
      for (const m of matchings) {
        const x = transferOf(m);
        add(x.to, 'income', x.amount);
        add(x.from, 'expense', x.amount);
      }
      continue;
    }
    const entries = batch && Array.isArray(batch.entries) && batch.entries.length ? batch.entries : [r];
    for (const e of entries) {
      const openid = String(e.openid || e.creatorOpenid || e.creator || '');
      if (!openid) continue;
      add(openid, e.direction === DIRECTION.CREDIT ? 'income' : 'expense', Number(e.amount) || 0);
    }
  }
  return out;
}

/**
 * 从房间记录 + 账平批次 matchings 推导当前用户毛收入/毛支出（积分「分」）。
 * 判定口径见 flowsByOpenid（同一实现，recordsFlowOf 只是取「我」的那一行）。
 * @param {Array} records
 * @param {Array} batches
 * @param {string} meOpenid
 * @returns {{income:number,expense:number}}
 */
function recordsFlowOf(records, batches, meOpenid) {
  const mine = flowsByOpenid(records, batches)[String(meOpenid || '')];
  return mine ? { income: Number(mine.income) || 0, expense: Number(mine.expense) || 0 } : { income: 0, expense: 0 };
}

/**
 * 当前用户结算流水（毛收入 / 毛支出 / 净额）。
 * 数据来源优先级：settlement.result 显式流水 > 房间记录 + 账平批次 matchings。
 * 金额同时给出积分口径（*Score）与分钱口径（*Cents，仅 money 模式且单价有效时）；
 * 净额 = 收入 - 支出，正=净得、负=净付、0=收支相抵。
 * @param {{meOpenid?:string, settleMode?:string, unitPriceCents?:number|null,
 *   result?:object, records?:Array, batches?:Array}} input
 * @returns {{settleMode:string,unitPriceCents:number|null,incomeScore:number,expenseScore:number,
 *   netScore:number,incomeCents:number|null,expenseCents:number|null,netCents:number|null,
 *   source:string}}
 */
function settlementFlow(input) {
  const p = input || {};
  const meOpenid = String(p.meOpenid || '');
  const mode = p.settleMode === SETTLE_MODE.MONEY ? SETTLE_MODE.MONEY : SETTLE_MODE.SCORE;
  const rawPrice = p.unitPriceCents;
  const price = mode === SETTLE_MODE.MONEY && rawPrice !== null && rawPrice !== undefined ? Number(rawPrice) : null;
  const hasPrice = price !== null && Number.isFinite(price);
  const explicit = resultFlowOf(p.result, meOpenid);
  const derived = explicit || recordsFlowOf(p.records, p.batches, meOpenid);
  const incomeScore = Number(derived.income) || 0;
  const expenseScore = Number(derived.expense) || 0;
  const netScore = incomeScore - expenseScore;
  const incomeCents = hasPrice ? amountCents(incomeScore, price) : null;
  const expenseCents = hasPrice ? amountCents(expenseScore, price) : null;
  const netCents = hasPrice ? amountCents(netScore, price) : null;
  return {
    settleMode: mode,
    unitPriceCents: hasPrice ? price : null,
    incomeScore,
    expenseScore,
    netScore,
    incomeCents,
    expenseCents,
    netCents,
    source: explicit ? 'result' : 'records'
  };
}

/**
 * 结算流水文案（当前用户口径，彻底替代房间总额校验文案）。
 * money：`收入 X 元 · 支出 Y 元 · 净得/净付 Z 元`（净 0 → 「收支相抵」）；
 * score：`收到 X 分 · 付出 Y 分 · 净得/净付 Z 分`（净 0 → 「收支相抵」）。
 * 金额只出现「元」字，禁止 ¥ / $；小数位与 money.formatYuan 一致（恒 2 位）。
 * 单价缺失（输入中）时退回积分口径，避免输出「— 元」。
 * @param {object} flow settlementFlow 结果
 * @returns {string}
 */
function settlementFlowText(flow) {
  const f = flow || {};
  const netScore = Number(f.netScore) || 0;
  const netScoreText = netScore > 0 ? `净得 ${netScore} 分` : netScore < 0 ? `净付 ${-netScore} 分` : '收支相抵';
  if (f.settleMode === SETTLE_MODE.MONEY && f.incomeCents !== null && f.incomeCents !== undefined) {
    const netCents = Number(f.netCents) || 0;
    const netText =
      netCents > 0 ? `净得 ${formatYuan(netCents)} 元` : netCents < 0 ? `净付 ${formatYuan(-netCents)} 元` : '收支相抵';
    return `收入 ${formatYuan(f.incomeCents)} 元 · 支出 ${formatYuan(f.expenseCents)} 元 · ${netText}`;
  }
  return `收到 ${Number(f.incomeScore) || 0} 分 · 付出 ${Number(f.expenseScore) || 0} 分 · ${netScoreText}`;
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
  recordDetailLines,
  batchHeaderText,
  batchNetByOpenid,
  batchPersonMeta,
  recordGroupMeta,
  revokeScopeSummary,
  scoreText,
  resultFlowOf,
  flowsByOpenid,
  recordsFlowOf,
  settlementFlow,
  settlementFlowText,
  revokeUnitLabel,
  revokeCopy,
  revokeScopeLines,
  revokeMineText
};
