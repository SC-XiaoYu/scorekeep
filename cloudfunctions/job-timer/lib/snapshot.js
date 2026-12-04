/* AUTO-GENERATED from packages/cloud-lib/snapshot.js — DO NOT EDIT */
/* 结算落库：三段式（加锁 → 写快照与汇总 → 定稿）开发文档 5.5.2
 * 另含分享 token（HMAC-SHA256）与报表脱敏数据。
 */
'use strict';

const crypto = require('crypto');
const C = require('../core/constants');
const money = require('../core/money');
const { now: clockNow, shanghaiDate } = require('../core/time');
const { err } = require('./errors');
const { withRoomTx, getDoc, fetchAll, memberId, withoutId } = require('./db');
const { emptyPending } = require('./pending');
const guard = require('./guard');
const { sumScores } = require('../core/score');
const { assertNoPendingRecords } = require('./invariants');

const { ROOM_STATUS, RECORD_STATUS, SETTLE_MODE } = C;

function buildPlayers(members, mode, unitPriceCents) {
  return (members || [])
    .map((m) => ({
      openid: m.openid,
      nickName: m.nickName,
      avatarFileID: m.avatarFileID || null,
      netScore: m.netScore || 0,
      left: m.state === 'left',
      amountCents: mode === SETTLE_MODE.MONEY ? money.amountCents(m.netScore || 0, unitPriceCents) : null
    }))
    .sort((a, b) => b.netScore - a.netScore);
}

function mvpOf(players) {
  if (!players.length) return [];
  const max = players.reduce((m, p) => Math.max(m, p.netScore), -Infinity);
  if (max <= 0) return [];
  return players.filter((p) => p.netScore === max).map((p) => p.openid);
}

function buildResult(players, mode, unitPriceCents) {
  const totals =
    mode === SETTLE_MODE.MONEY
      ? money.totalsOf(players, unitPriceCents)
      : { creditCents: 0, debitCents: 0 };
  const scoreSum = players.reduce((s, p) => s + p.netScore, 0);
  return {
    players,
    totalScore: scoreSum,
    mvpOpenids: mvpOf(players),
    unitPriceCents: mode === SETTLE_MODE.MONEY ? unitPriceCents : null,
    totals
  };
}

function compactRecords(records) {
  return (records || []).map((r) => ({
    id: r._id,
    type: r.type,
    status: r.status,
    amount: r.amount,
    from: r.fromOpenid || null,
    to: r.toOpenid || null,
    direction: r.direction || null,
    creator: r.creatorOpenid || null,
    batchId: r.batchId || null,
    seq: r.seq,
    at: r.createdAt || null
  }));
}

function compactBatches(batches) {
  return (batches || []).map((b) => ({
    batchId: b._id,
    status: b.status,
    createdAt: b.createdAt,
    closeTrigger: b.closeTrigger || null,
    creditTotal: b.creditTotal || 0,
    debitTotal: b.debitTotal || 0,
    entries: b.entries || [],
    matchings: b.matchings || [],
    noWinOpenids: b.noWinOpenids || []
  }));
}

/**
 * 结算三段式落库；幂等（同一 settlementId 可重放）
 * @returns {object|null} result
 */
async function completeSettlement(db, roomId, settlementId) {
  let settlement = await getDoc(db, 'settlements', settlementId);
  if (!settlement) throw err('ERR_STATE_DRIFT', { reason: 'settlement_missing' });
  if (settlement.status === 'passed') return settlement.result;

  const mode = settlement.settleMode;
  const price = mode === SETTLE_MODE.MONEY ? settlement.unitPriceCents : null;

  // ① 加锁：固化结算参数，阻止新写入（房间仍显示「结算中」）
  let alreadyPassed = false;
  await withRoomTx(db, roomId, async (tx, room) => {
    const snap = await tx.collection('settlements').doc(settlementId).get();
    const st = snap.data;
    if (!st || st.roomId !== roomId) throw err('ERR_STATE_DRIFT', { reason: 'settlement_room_mismatch' });
    if (st.status === 'passed') {
      alreadyPassed = true;
      return;
    }
    // 过期/被拒/已撤销的结算不允许再被定稿（审查报告 P0-4）
    if (st.status !== 'pending' && st.status !== 'snapshotting') {
      throw err('ERR_STATE_DRIFT', { reason: 'settlement_not_settleable', status: st.status });
    }
    if (room.status !== ROOM_STATUS.SETTLING) throw err('ERR_ROOM_LOCKED');
    await tx.collection('settlements').doc(settlementId).update({
      data: { status: 'snapshotting', snapshotAt: clockNow() }
    });
  });
  if (alreadyPassed) {
    const passed = await getDoc(db, 'settlements', settlementId);
    return passed ? passed.result : null;
  }

  // ② 写快照 + 每日汇总（可分块，幂等）
  const members = await (async () => {
    const res = await db.collection('room_members').where({ roomId }).limit(100).get();
    return (res && res.data) || [];
  })();
  const records = await fetchAll(() => db.collection('records').where({ roomId }), { pageSize: 200, maxPages: 25 });
  const batches = await (async () => {
    const res = await db.collection('batches').where({ roomId }).limit(100).get();
    return (res && res.data) || [];
  })();

  const players = buildPlayers(members, mode, price);
  const result = buildResult(players, mode, price);
  const settledAt = clockNow();
  const date = shanghaiDate(settledAt);

  const snapshot = {
    _id: settlementId,
    roomId,
    roomCode: settlement.roomCode || (await getDoc(db, 'rooms', roomId)).code,
    settlementId,
    settledAt,
    settleMode: mode,
    unitPriceCents: price,
    participants: players,
    mvpOpenids: result.mvpOpenids,
    totals: {
      creditCents: result.totals.creditCents,
      debitCents: result.totals.debitCents,
      scoreSum: result.totalScore
    },
    records: compactRecords(records),
    batches: compactBatches(batches),
    expireAt: settledAt + C.HISTORY_TTL_MS,
    createdAt: clockNow()
  };
  await db.collection('history_snapshots').doc(settlementId).set({ data: withoutId(snapshot) });

  // 每日汇总：每位参与者一条，长期保留（PRD 4.13.1）
  await Promise.all(
    players.map((p) =>
      db
        .collection('daily_summaries')
        .doc(`${date}_${p.openid}_${roomId}`)
        .set({
          data: {
            openid: p.openid,
            date,
            roomId,
            roomCode: snapshot.roomCode,
            settlementId,
            settledAt,
            netScore: p.netScore,
            playerCount: players.length,
            settleMode: mode,
            unitPriceCents: price
          }
        })
        .catch((e) => {
          // 日历是派生数据，写失败不回滚结算（旧索引/瞬时故障不应卡死房间）
          console.error('[snapshot] daily_summaries failed', roomId, p.openid, e && (e.errMsg || e.message));
        })
    )
  );

  // 定稿前不变量：Σ净分=0、无 pending 记录、换算应收=应付（I-1/I-4/I-6）
  const scoreSum = sumScores(members);
  if (scoreSum !== 0) throw err('ERR_INVARIANT_BROKEN', { sum: scoreSum, stage: 'settle_before_finalize' });
  await assertNoPendingRecords(db, roomId, 'settle_before_finalize');
  if (mode === SETTLE_MODE.MONEY && result.totals.creditCents !== result.totals.debitCents) {
    throw err('ERR_INVARIANT_BROKEN', { reason: 'amount_totals', stage: 'settle_before_finalize' });
  }

  // ③ 定稿（状态守卫：只允许 snapshotting → passed）
  await withRoomTx(db, roomId, async (tx, room) => {
    const snap = await tx.collection('settlements').doc(settlementId).get();
    const st = snap.data;
    if (!st || st.roomId !== roomId) throw err('ERR_STATE_DRIFT', { reason: 'settlement_room_mismatch' });
    if (st.status === 'passed') return;
    if (st.status !== 'snapshotting') {
      throw err('ERR_STATE_DRIFT', { reason: 'settlement_not_snapshotting', status: st.status });
    }
    if (room.status !== ROOM_STATUS.SETTLING) throw err('ERR_ROOM_LOCKED');
    guard.assertPendingConsistent(room);
    const p = room.pending || {};
    if (room.activeBatchId || (p.charge && p.charge.count > 0) || p.revoke) {
      throw err('ERR_STATE_DRIFT', { reason: 'pending_before_settle' });
    }
    await tx.collection('settlements').doc(settlementId).update({
      data: { status: 'passed', resolvedAt: clockNow(), result: db.command.set(result) }
    });
    await tx.collection('rooms').doc(roomId).update({
      data: {
        status: ROOM_STATUS.SETTLED,
        settledAt,
        settleExpiresAt: null,
        forceDeleteAt: null,
        activeSettlementId: null,
        pending: db.command.set(emptyPending())
      }
    });
  });

  return result;
}

// ── 分享 token（HMAC-SHA256；不落库，随快照 7 天失效）
let shareSecretWarned = false;
function shareSecret() {
  const secret = process.env.SHARE_SECRET;
  if (!secret || secret.length < 16) {
    if (!shareSecretWarned) {
      console.warn('[share] SHARE_SECRET 未配置或过短（至少 16 字符），分享 token 将不下发/不通过');
      shareSecretWarned = true;
    }
    return null;
  }
  return secret;
}

function b64url(buf) {
  return Buffer.from(buf)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function signShareToken(settlementId, anonymous) {
  const secret = shareSecret();
  if (!secret) return null;
  const payload = b64url(JSON.stringify({ v: 1, sid: settlementId, anonymous: !!anonymous }));
  const sig = b64url(crypto.createHmac('sha256', secret).update(payload).digest());
  return `${payload}.${sig}`;
}

/** 验签；失败返回 null（统一 ERR_SHARE_INVALID，不泄露原因） */
function verifyShareToken(token) {
  if (typeof token !== 'string' || token.indexOf('.') === -1) return null;
  const secret = shareSecret();
  if (!secret) return null;
  const [payload, sig] = token.split('.');
  if (!payload || !sig) return null;
  const expect = b64url(crypto.createHmac('sha256', secret).update(payload).digest());
  const a = Buffer.from(sig);
  const b = Buffer.from(expect);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const obj = JSON.parse(Buffer.from(payload.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
    if (!obj || obj.v !== 1 || !obj.sid) return null;
    return obj;
  } catch (e) {
    return null;
  }
}

/** 脱敏报表（不含 openid / 逐笔 / 头像，PRD 14.3-2） */
function buildShareReport(snapshot, anonymous) {
  const players = (snapshot.participants || []).map((p, i) => ({
    label: anonymous ? `玩家 ${i + 1}` : p.nickName,
    netScore: p.netScore,
    amountCents: p.amountCents === undefined ? null : p.amountCents,
    isMvp: (snapshot.mvpOpenids || []).indexOf(p.openid) >= 0
  }));
  return {
    roomCode: snapshot.roomCode,
    settledAt: snapshot.settledAt,
    playerCount: (snapshot.participants || []).length,
    settleMode: snapshot.settleMode,
    unitPriceCents: snapshot.unitPriceCents,
    players,
    totals: {
      creditCents: snapshot.totals ? snapshot.totals.creditCents : 0,
      debitCents: snapshot.totals ? snapshot.totals.debitCents : 0
    }
  };
}

module.exports = {
  buildPlayers,
  mvpOf,
  buildResult,
  compactRecords,
  compactBatches,
  completeSettlement,
  signShareToken,
  verifyShareToken,
  buildShareReport,
  shareSecret
};
