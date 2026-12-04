'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { createHarness } = require('../helpers/harness');

test('结算全流程：全票 → 锁定只读 → 净分/金额/MVP/合计', async () => {
  const h = createHarness({ startAt: Date.parse('2026-12-04T20:00:00+08:00') });
  const room = await h.act('A', 'room.create', { settleMode: 'money', unitPriceCents: 100 });
  await h.act('B', 'room.join', { code: room.code });
  await h.act('C', 'room.join', { code: room.code });
  await h.act('A', 'record.pay', { roomId: room.roomId, toOpenid: 'B', amount: 30 });
  await h.act('B', 'record.pay', { roomId: room.roomId, toOpenid: 'C', amount: 10 });

  const req = await h.act('A', 'settle.request', { roomId: room.roomId });
  assert.deepStrictEqual(req.requiredOpenids.sort(), ['B', 'C']);
  assert.strictEqual(req.autoPassed, false);
  const preview = {};
  for (const p of req.preview.players) preview[p.openid] = p;
  assert.strictEqual(preview.A.netScore, -30);
  assert.strictEqual(preview.B.netScore, 20);
  assert.strictEqual(preview.C.netScore, 10);
  assert.strictEqual((await h.room(room.roomId)).status, 'settling');

  // 结算中禁止记账
  await assert.rejects(
    () => h.act('A', 'record.pay', { roomId: room.roomId, toOpenid: 'B', amount: 1 }),
    (e) => e.code === 'ERR_ROOM_LOCKED'
  );

  const partial = await h.act('B', 'settle.respond', {
    roomId: room.roomId,
    settlementId: req.settlementId,
    accept: true
  });
  assert.strictEqual(partial.status, 'pending');

  const done = await h.act('C', 'settle.respond', {
    roomId: room.roomId,
    settlementId: req.settlementId,
    accept: true
  });
  assert.strictEqual(done.status, 'passed');
  assert.ok(done.result);
  const players = {};
  for (const p of done.result.players) players[p.openid] = p;
  assert.strictEqual(players.A.amountCents, -3000);
  assert.strictEqual(players.B.amountCents, 2000);
  assert.strictEqual(players.C.amountCents, 1000);
  assert.deepStrictEqual([...done.result.mvpOpenids], ['B']);
  assert.strictEqual(done.result.totals.creditCents, 3000);
  assert.strictEqual(done.result.totals.debitCents, 3000);

  const roomAfter = await h.room(room.roomId);
  assert.strictEqual(roomAfter.status, 'settled');
  assert.strictEqual(roomAfter.pending.settlement, null);

  const result = await h.act('B', 'settle.result', { roomId: room.roomId });
  const meP = result.players.find((p) => p.openid === 'B');
  assert.strictEqual(meP.isMe, true);
  assert.strictEqual(meP.isMvp, true);
  assert.strictEqual(result.totals.creditCents, 3000);
  assert.ok(result.shareTokens.named && result.shareTokens.anonymous);

  await assert.rejects(
    () => h.act('A', 'record.pay', { roomId: room.roomId, toOpenid: 'B', amount: 1 }),
    (e) => e.code === 'ERR_ROOM_SETTLED'
  );
});

test('历史详情：7 天内明细、分享报表脱敏、匿名、每日汇总与统计', async () => {
  const h = createHarness({ startAt: Date.parse('2026-12-04T20:00:00+08:00') });
  const room = await h.act('A', 'room.create', { settleMode: 'money', unitPriceCents: 100 });
  await h.act('B', 'room.join', { code: room.code });
  await h.act('A', 'record.pay', { roomId: room.roomId, toOpenid: 'B', amount: 30 });
  const req = await h.act('A', 'settle.request', { roomId: room.roomId });
  await h.act('B', 'settle.respond', { roomId: room.roomId, settlementId: req.settlementId, accept: true });

  const detail = await h.act('A', 'history.detail', { roomId: room.roomId });
  assert.strictEqual(detail.available, true);
  assert.strictEqual(detail.snapshot.participants.length, 2);
  assert.strictEqual(detail.snapshot.records.length, 1);
  assert.strictEqual(detail.snapshot.records[0].type, 'pay');
  assert.ok(detail.shareTokens.named);

  const named = await h.act('Z', 'history.share', { token: detail.shareTokens.named });
  assert.strictEqual(named.report.roomCode, room.code);
  assert.strictEqual(named.report.players.length, 2);
  assert.ok(named.report.players.some((p) => p.label === '用户A'));
  assert.ok(!('openid' in named.report.players[0]));
  assert.ok(!('records' in named.report));

  const anon = await h.act('Z', 'history.share', { token: detail.shareTokens.anonymous });
  assert.deepStrictEqual(
    anon.report.players.map((p) => p.label),
    ['玩家 1', '玩家 2']
  );
  assert.strictEqual(anon.report.players[0].netScore, 30);

  await assert.rejects(
    () => h.act('Z', 'history.share', { token: 'bad.token' }),
    (e) => e.code === 'ERR_SHARE_INVALID'
  );

  const month = await h.act('A', 'stats.month', { month: '2026-12' });
  assert.strictEqual(month.totalRooms, 1);
  assert.strictEqual(month.totalScore, -30);
  assert.strictEqual(month.days.length, 1);
  assert.strictEqual(month.days[0].date, '2026-12-04');
  assert.strictEqual(month.days[0].rooms, 1);
  assert.strictEqual(month.days[0].hasDetail, true);

  const day = await h.act('A', 'stats.day', { date: '2026-12-04' });
  assert.strictEqual(day.rooms.length, 1);
  assert.strictEqual(day.rooms[0].detailAvailable, true);
  assert.strictEqual(day.totalScore, -30);

  const poster = await h.act('A', 'history.poster', { roomId: room.roomId, anonymous: true });
  // 匿名按净分降序编号：B(+30)=玩家1，A(-30)=玩家2
  assert.strictEqual(poster.players[0].label, '玩家 1');
  assert.strictEqual(poster.players[0].netScore, 30);
  assert.strictEqual(poster.players.find((p) => p.isMe).label, '玩家 2');

  // 8 天后：明细过期，仅摘要
  h.advance(8 * 86400000);
  const expired = await h.act('A', 'history.detail', { roomId: room.roomId });
  assert.strictEqual(expired.available, false);
  assert.strictEqual(expired.summary.myNetScore, -30);
  await assert.rejects(() => h.act('A', 'history.poster', { roomId: room.roomId }), (e) => e.code === 'ERR_HISTORY_EXPIRED');
  await assert.rejects(() => h.act('Z', 'history.share', { token: detail.shareTokens.named }), (e) => e.code === 'ERR_SHARE_INVALID');
});

test('只记分结算：不出金额、合计为 0、MVP 并列', async () => {
  const h = createHarness();
  const room = await h.threePlayerRoom();
  await h.act('A', 'record.pay', { roomId: room.roomId, toOpenid: 'B', amount: 20 });
  await h.act('C', 'record.pay', { roomId: room.roomId, toOpenid: 'B', amount: 20 });
  const req = await h.act('B', 'settle.request', { roomId: room.roomId });
  await h.act('A', 'settle.respond', { roomId: room.roomId, settlementId: req.settlementId, accept: true });
  const done = await h.act('C', 'settle.respond', { roomId: room.roomId, settlementId: req.settlementId, accept: true });
  assert.strictEqual(done.status, 'passed');
  assert.strictEqual(done.result.unitPriceCents, null);
  assert.strictEqual(done.result.totals.creditCents, 0);
  for (const p of done.result.players) assert.strictEqual(p.amountCents, null);
  assert.deepStrictEqual([...done.result.mvpOpenids].sort(), ['B']);
  // B 独得 +40
  const b = done.result.players.find((p) => p.openid === 'B');
  assert.strictEqual(b.netScore, 40);
});

test('结算前置拦截：有待确认收取 / 收集中对账 / 人数不足', async () => {
  const h = createHarness();
  const room = await h.act('A', 'room.create', { settleMode: 'score' });
  await assert.rejects(
    () => h.act('A', 'settle.request', { roomId: room.roomId }),
    (e) => e.code === 'ERR_SETTLE_NEED_2'
  );
  await h.act('B', 'room.join', { code: room.code });
  const charge = await h.act('B', 'record.chargeCreate', { roomId: room.roomId, fromOpenid: 'A', amount: 5 });
  await assert.rejects(
    () => h.act('A', 'settle.request', { roomId: room.roomId }),
    (e) => e.code === 'ERR_PENDING_CHARGE'
  );
  await h.act('B', 'record.chargeCancel', { roomId: room.roomId, recordId: charge.recordId });

  await h.act('A', 'record.unspecifiedSubmit', { roomId: room.roomId, direction: 'credit', amount: 10 });
  await assert.rejects(
    () => h.act('A', 'settle.request', { roomId: room.roomId }),
    (e) => e.code === 'ERR_PENDING_BATCH'
  );
});

test('结算被拒绝：房间回到进行中并可继续记账', async () => {
  const h = createHarness();
  const room = await h.act('A', 'room.create', { settleMode: 'score' });
  await h.act('B', 'room.join', { code: room.code });
  const req = await h.act('A', 'settle.request', { roomId: room.roomId });
  const out = await h.act('B', 'settle.respond', {
    roomId: room.roomId,
    settlementId: req.settlementId,
    accept: false
  });
  assert.strictEqual(out.status, 'rejected');
  const roomAfter = await h.room(room.roomId);
  assert.strictEqual(roomAfter.status, 'playing');
  assert.strictEqual(roomAfter.pending.settlement, null);
  await h.act('A', 'record.pay', { roomId: room.roomId, toOpenid: 'B', amount: 5 });
  assert.strictEqual((await h.netScores(room.roomId)).A, -5);
});

test('P1-15 历史快照保留不指定收付的归属人，且只在批次区展示', async () => {
  const h = createHarness();
  const room = await h.act('A', 'room.create', { settleMode: 'score' });
  await h.act('B', 'room.join', { code: room.code });
  await h.act('A', 'record.unspecifiedSubmit', { roomId: room.roomId, direction: 'credit', amount: 40 });
  await h.act('B', 'record.unspecifiedSubmit', { roomId: room.roomId, direction: 'debit', amount: 40 });
  const st = await h.act('A', 'settle.request', { roomId: room.roomId });
  await h.act('B', 'settle.respond', { roomId: room.roomId, settlementId: st.settlementId, accept: true });

  const detail = await h.act('A', 'history.detail', { roomId: room.roomId });
  assert.strictEqual(detail.available, true);
  const unspecified = detail.snapshot.records.filter((r) => r.type === 'unspecified');
  assert.strictEqual(unspecified.length, 2);
  assert.deepStrictEqual(unspecified.map((r) => r.creator).sort(), ['A', 'B']);
  assert.strictEqual(detail.snapshot.batches.length, 1);
  assert.strictEqual(detail.snapshot.batches[0].matchings.length, 1);
});
test('创建房默认只记分，结算时可切换为按分换算', async () => {
  const h = createHarness();
  const room = await h.act('A', 'room.create', { settleMode: 'score' });
  await h.act('B', 'room.join', { code: room.code });
  await h.act('A', 'record.pay', { roomId: room.roomId, toOpenid: 'B', amount: 10 });

  const req = await h.act('A', 'settle.request', {
    roomId: room.roomId,
    settleMode: 'money',
    unitPriceCents: 100
  });
  assert.strictEqual(req.settleMode, 'money');
  assert.strictEqual(req.unitPriceCents, 100);
  const roomDoc = await h.room(room.roomId);
  assert.strictEqual(roomDoc.settleMode, 'money');
  assert.strictEqual(roomDoc.unitPriceCents, 100);

  await h.act('B', 'settle.respond', { roomId: room.roomId, settlementId: req.settlementId, accept: true });
  const result = await h.act('A', 'settle.result', { roomId: room.roomId });
  assert.strictEqual(result.settleMode, 'money');
  assert.strictEqual(result.unitPriceCents, 100);
  const a = result.players.find((p) => p.openid === 'A');
  assert.strictEqual(a.amountCents, -1000);
});