/* 统计域：月历聚合 / 当日列表（开发文档 4.13） */
'use strict';

const C = require('../core/constants');
const time = require('../core/time');
const { err } = require('../lib/errors');
const { fetchAll } = require('../lib/db');

function assertMonth(month) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(String(month || ''))) throw err('ERR_INVALID_PARAM');
}

function assertDate(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) throw err('ERR_INVALID_PARAM');
}

async function statsMonth(ctx, payload) {
  const month = payload && payload.month;
  assertMonth(month);
  const range = time.monthRange(month);
  const rows = await fetchAll(
    () =>
      ctx.db.collection('daily_summaries').where({
        openid: ctx.openid,
        date: ctx.db.command.gte(range.start).and(ctx.db.command.lte(range.end))
      }),
    { pageSize: 100, maxPages: 3 }
  );
  const now = ctx.now();
  const byDate = {};
  let totalScore = 0;
  for (const r of rows) {
    totalScore += r.netScore || 0;
    const d = byDate[r.date] || (byDate[r.date] = { date: r.date, score: 0, rooms: 0, hasDetail: false });
    d.score += r.netScore || 0;
    d.rooms += 1;
    if ((r.settledAt || 0) + C.HISTORY_TTL_MS > now) d.hasDetail = true;
  }
  const days = Object.keys(byDate)
    .sort()
    .map((d) => byDate[d]);
  return {
    data: { month, totalScore, totalRooms: rows.length, days },
    rev: null
  };
}

async function statsDay(ctx, payload) {
  const date = payload && payload.date;
  assertDate(date);
  const rows = await fetchAll(
    () => ctx.db.collection('daily_summaries').where({ openid: ctx.openid, date }),
    { pageSize: 100, maxPages: 2 }
  );
  const now = ctx.now();
  const rooms = rows
    .slice()
    .sort((a, b) => (b.settledAt || 0) - (a.settledAt || 0))
    .map((r) => ({
      roomId: r.roomId,
      roomCode: r.roomCode,
      settledAt: r.settledAt,
      netScore: r.netScore,
      playerCount: r.playerCount,
      settleMode: r.settleMode,
      unitPriceCents: r.unitPriceCents,
      detailAvailable: (r.settledAt || 0) + C.HISTORY_TTL_MS > now
    }));
  return {
    data: { date, totalScore: rooms.reduce((s, r) => s + r.netScore, 0), rooms },
    rev: null
  };
}

module.exports = {
  'stats.month': statsMonth,
  'stats.day': statsDay
};
