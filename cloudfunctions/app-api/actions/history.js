/* 历史/报表域：详情 / 海报数据 / 分享报表（开发文档 4.13.3~4.13.5） */
'use strict';

const C = require('../core/constants');
const money = require('../core/money');
const { err } = require('../lib/errors');
const { getDoc, memberId } = require('../lib/db');
const { signShareToken, verifyShareToken, buildShareReport } = require('../lib/snapshot');
const { SETTLE_MODE } = C;

async function findSnapshot(db, roomId, settlementId) {
  if (settlementId) {
    const s = await getDoc(db, 'history_snapshots', settlementId);
    if (s && s.roomId === roomId) return s;
  }
  const res = await db
    .collection('history_snapshots')
    .where({ roomId })
    .orderBy('settledAt', 'desc')
    .limit(1)
    .get();
  return (res && res.data && res.data[0]) || null;
}

async function isParticipant(db, roomId, openid, snapshot) {
  if (snapshot && (snapshot.participants || []).some((p) => p.openid === openid)) return true;
  const m = await getDoc(db, 'room_members', memberId(roomId, openid));
  return !!m;
}

async function historyDetail(ctx, payload) {
  const db = ctx.db;
  const roomId = payload && payload.roomId;
  if (!roomId) throw err('ERR_INVALID_PARAM');
  const snapshot = await findSnapshot(db, roomId, payload && payload.settlementId);
  if (!snapshot) {
    // 无快照：尝试每日汇总给摘要
    const res = await db.collection('daily_summaries').where({ roomId, openid: ctx.openid }).limit(1).get();
    const row = (res && res.data && res.data[0]) || null;
    if (!row) throw err('ERR_NOT_PARTICIPANT');
    return {
      data: {
        available: false,
        summary: {
          roomCode: row.roomCode,
          settledAt: row.settledAt,
          playerCount: row.playerCount,
          myNetScore: row.netScore
        }
      },
      rev: null
    };
  }
  if (!(await isParticipant(db, roomId, ctx.openid, snapshot))) throw err('ERR_NOT_PARTICIPANT');

  const now = ctx.now();
  if (now >= snapshot.expireAt) {
    const mine = (snapshot.participants || []).find((p) => p.openid === ctx.openid);
    return {
      data: {
        available: false,
        summary: {
          roomCode: snapshot.roomCode,
          settledAt: snapshot.settledAt,
          playerCount: (snapshot.participants || []).length,
          myNetScore: mine ? mine.netScore : 0
        }
      },
      rev: null
    };
  }

  return {
    data: {
      available: true,
      myOpenid: ctx.openid,
      snapshot: {
        roomCode: snapshot.roomCode,
        settledAt: snapshot.settledAt,
        settleMode: snapshot.settleMode,
        unitPriceCents: snapshot.unitPriceCents,
        participants: snapshot.participants,
        mvpOpenids: snapshot.mvpOpenids,
        totals: snapshot.totals,
        records: snapshot.records,
        batches: snapshot.batches
      },
      shareTokens: {
        named: signShareToken(snapshot.settlementId, false),
        anonymous: signShareToken(snapshot.settlementId, true)
      }
    },
    rev: null
  };
}

async function historyPoster(ctx, payload) {
  const db = ctx.db;
  const roomId = payload && payload.roomId;
  const anonymous = !!(payload && payload.anonymous);
  if (!roomId) throw err('ERR_INVALID_PARAM');
  const snapshot = await findSnapshot(db, roomId, payload && payload.settlementId);
  if (!snapshot) throw err('ERR_HISTORY_EXPIRED');
  if (!(await isParticipant(db, roomId, ctx.openid, snapshot))) throw err('ERR_NOT_PARTICIPANT');
  if (ctx.now() >= snapshot.expireAt) throw err('ERR_HISTORY_EXPIRED');

  const players = (snapshot.participants || []).map((p, i) => ({
    label: anonymous ? `玩家 ${i + 1}` : p.nickName,
    netScore: p.netScore,
    amountCents: p.amountCents === undefined ? null : p.amountCents,
    isMvp: (snapshot.mvpOpenids || []).indexOf(p.openid) >= 0,
    isMe: p.openid === ctx.openid
  }));
  return {
    data: {
      roomCode: snapshot.roomCode,
      settledAt: snapshot.settledAt,
      settleMode: snapshot.settleMode,
      unitPriceCents: snapshot.unitPriceCents,
      players,
      totals: snapshot.totals,
      anonymous
    },
    rev: null
  };
}

async function historyShare(ctx, payload) {
  const db = ctx.db;
  const token = payload && payload.token;
  const parsed = verifyShareToken(token);
  if (!parsed) throw err('ERR_SHARE_INVALID');
  const snapshot = await getDoc(db, 'history_snapshots', parsed.sid);
  if (!snapshot) throw err('ERR_SHARE_INVALID');
  if (ctx.now() >= snapshot.expireAt) throw err('ERR_SHARE_INVALID');
  if (!snapshot.participants) throw err('ERR_SHARE_INVALID');
  const report = buildShareReport(snapshot, !!parsed.anonymous);
  return { data: { report, anonymous: !!parsed.anonymous }, rev: null };
}

module.exports = {
  'history.detail': historyDetail,
  'history.poster': historyPoster,
  'history.share': historyShare,
  // 供 settle.result 兜底
  findSnapshot,
  isParticipant
};
