'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { createHarness } = require('../helpers/harness');
const { fetchAll } = require('../../cloudfunctions/app-api/lib/db');
const { compactRecords, compactBatches } = require('../../cloudfunctions/app-api/lib/snapshot');
const settleTask = require('../../cloudfunctions/job-timer/tasks/settle');

/** 建 A/B 两人房并记 n 笔 A→B 的 pay，返回 { h, room } */
async function roomWithPays(n, opts) {
  const h = createHarness(opts);
  const room = await h.act('A', 'room.create', { settleMode: 'money', unitPriceCents: 100 });
  await h.act('B', 'room.join', { code: room.code });
  for (let i = 0; i < n; i++) {
    await h.act('A', 'record.pay', { roomId: room.roomId, toOpenid: 'B', amount: 1 });
  }
  return { h, room };
}

/** 全票结算，返回 settlementId */
async function settleAll(h, roomId) {
  const req = await h.act('A', 'settle.request', { roomId });
  await h.act('B', 'settle.respond', { roomId, settlementId: req.settlementId, accept: true });
  return req.settlementId;
}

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

// ── CR-12 历史快照分块落库（B1）
test('CR-12 快照分块：401 笔结算→摘要只存计数、3 个记录块、history.detail 拼回 401 条', async () => {
  const { h, room } = await roomWithPays(401, { startAt: Date.parse('2026-12-04T20:00:00+08:00') });
  const settlementId = await settleAll(h, room.roomId);

  // 摘要文档：只留元数据 + 计数，不再内联明细（避免单文档 1MB）
  const summary = await h.snapshot(settlementId);
  assert.strictEqual(summary.schemaVersion, 2);
  assert.ok(!('records' in summary));
  assert.ok(!('batches' in summary));
  assert.strictEqual(summary.recordsCount, 401);
  assert.strictEqual(summary.batchCount, 0);
  assert.deepStrictEqual(summary.chunkCount, { records: 3, batches: 0 });

  // 记录块：200 / 200 / 1，_id 为 settlementId + r + 序号
  const chunks = (
    await h.db
      .collection('history_chunks')
      .where({ settlementId, kind: 'records' })
      .orderBy('chunkIndex', 'asc')
      .get()
  ).data;
  assert.deepStrictEqual(
    chunks.map((c) => c.itemCount),
    [200, 200, 1]
  );
  assert.deepStrictEqual(
    chunks.map((c) => c._id),
    [`${settlementId}_r000`, `${settlementId}_r001`, `${settlementId}_r002`]
  );
  assert.deepStrictEqual(
    chunks.map((c) => c.chunkIndex),
    [0, 1, 2]
  );
  assert.ok(chunks.every((c) => c.roomId === room.roomId && c.expireAt === summary.expireAt));
  assert.ok(chunks.every((c) => Array.isArray(c.items) && c.items.length === c.itemCount));

  // history.detail：数组数量、顺序、字段与 compactRecords 完全一致（响应键不变，小程序零改动）
  const raw = await fetchAll(() => h.db.collection('records').where({ roomId: room.roomId }), {
    pageSize: 200,
    maxPages: 25
  });
  const expected = compactRecords(raw);
  assert.strictEqual(expected.length, 401);

  const detail = await h.act('A', 'history.detail', { roomId: room.roomId });
  assert.strictEqual(detail.available, true);
  assert.ok(Array.isArray(detail.snapshot.records));
  assert.ok(Array.isArray(detail.snapshot.batches));
  assert.strictEqual(detail.snapshot.records.length, 401);
  assert.deepStrictEqual(detail.snapshot.records, expected);
});

test('CR-12 批次分块：45 个批次 → 3 块 [20,20,5]、b 序号、读回顺序与 compactBatches 一致', async () => {
  const h = createHarness({ startAt: Date.parse('2026-12-04T20:00:00+08:00') });
  const room = await h.act('A', 'room.create', { settleMode: 'score' });
  await h.act('B', 'room.join', { code: room.code });
  // 预置 45 个已定稿批次（快照只读 batches 集合并按 createdAt 无关的存储顺序压缩）
  for (let i = 0; i < 45; i++) {
    await h.db
      .collection('batches')
      .doc(`batch_${String(i).padStart(2, '0')}`)
      .set({
        data: {
          roomId: room.roomId,
          status: 'balanced',
          createdAt: h.now() + i,
          closeTrigger: 'manual',
          creditTotal: i,
          debitTotal: i,
          entries: [],
          matchings: [],
          noWinOpenids: []
        }
      });
  }
  const settlementId = await settleAll(h, room.roomId);

  const summary = await h.snapshot(settlementId);
  assert.strictEqual(summary.batchCount, 45);
  assert.strictEqual(summary.recordsCount, 0);
  assert.deepStrictEqual(summary.chunkCount, { records: 0, batches: 3 });

  const chunks = (
    await h.db
      .collection('history_chunks')
      .where({ settlementId, kind: 'batches' })
      .orderBy('chunkIndex', 'asc')
      .get()
  ).data;
  assert.deepStrictEqual(
    chunks.map((c) => c.itemCount),
    [20, 20, 5]
  );
  assert.deepStrictEqual(
    chunks.map((c) => c._id),
    [`${settlementId}_b000`, `${settlementId}_b001`, `${settlementId}_b002`]
  );
  assert.deepStrictEqual(
    chunks.map((c) => c.chunkIndex),
    [0, 1, 2]
  );
  assert.ok(chunks.every((c) => c.kind === 'batches' && c.items.length === c.itemCount));

  // 读回拼装顺序与 compactBatches（同一批次集合、同一查询形态）完全一致
  const raw = (await h.db.collection('batches').where({ roomId: room.roomId }).limit(100).get()).data;
  const expected = compactBatches(raw);
  assert.strictEqual(expected.length, 45);
  const detail = await h.act('A', 'history.detail', { roomId: room.roomId });
  assert.strictEqual(detail.available, true);
  assert.deepStrictEqual(detail.snapshot.batches, expected);
});

test('CR-12 J-15 重放幂等：块数不变、无重复 _id、高序号脏块被清', async () => {
  const { h, room } = await roomWithPays(5);
  const settlementId = await settleAll(h, room.roomId);

  const before = (await h.db.collection('history_chunks').where({ settlementId }).get()).data;
  assert.strictEqual(before.length, 1);

  // 上次多块运行残留的脏块（序号 99）
  await h.db
    .collection('history_chunks')
    .doc(`${settlementId}_r099`)
    .set({
      data: {
        roomId: room.roomId,
        settlementId,
        chunkIndex: 99,
        kind: 'records',
        items: [{ id: 'dirty' }],
        itemCount: 1,
        expireAt: h.now() + 604800000,
        createdAt: h.now()
      }
    });

  // 模拟阶段② 中断：结算回 snapshotting（旧 snapshotAt），房间回 settling 供三段式重放
  await h.db
    .collection('settlements')
    .doc(settlementId)
    .update({ data: { status: 'snapshotting', snapshotAt: h.now() - 120000 } });
  await h.db.collection('rooms').doc(room.roomId).update({ data: { status: 'settling' } });

  const out = await settleTask.run({ db: h.db, now: h.now });
  assert.strictEqual(out.J15, 1);

  const after = (await h.db.collection('history_chunks').where({ settlementId }).get()).data;
  assert.strictEqual(after.length, before.length); // 脏块已清、无重复写入
  assert.deepStrictEqual(
    after.map((c) => c._id),
    [`${settlementId}_r000`]
  );

  const summary = await h.snapshot(settlementId);
  assert.strictEqual(summary.schemaVersion, 2);
  assert.strictEqual(summary.recordsCount, 5);
  assert.deepStrictEqual(summary.chunkCount, { records: 1, batches: 0 });
  assert.strictEqual((await h.db.collection('settlements').doc(settlementId).get()).data.status, 'passed');
  assert.strictEqual((await h.room(room.roomId)).status, 'settled');

  const detail = await h.act('A', 'history.detail', { roomId: room.roomId });
  assert.strictEqual(detail.available, true);
  assert.strictEqual(detail.snapshot.records.length, 5);
});

test('CR-12 v1 旧格式（内联数组、无 schemaVersion）仍可读', async () => {
  const { h, room } = await roomWithPays(1);
  const settlementId = await settleAll(h, room.roomId);
  const v2 = await h.snapshot(settlementId);

  // 写回上线前的 v1 形态，并删掉分块，证明旧格式不依赖 history_chunks
  const legacy = {
    roomId: v2.roomId,
    roomCode: v2.roomCode,
    settlementId: v2.settlementId,
    settledAt: v2.settledAt,
    settleMode: v2.settleMode,
    unitPriceCents: v2.unitPriceCents,
    participants: v2.participants,
    mvpOpenids: v2.mvpOpenids,
    totals: v2.totals,
    records: [
      {
        id: 'legacy_r1',
        type: 'pay',
        status: 'effective',
        amount: 1,
        from: 'A',
        to: 'B',
        direction: null,
        creator: 'A',
        batchId: null,
        seq: 1,
        at: h.now()
      }
    ],
    batches: [],
    expireAt: h.now() + 604800000,
    createdAt: h.now()
  };
  await h.db.collection('history_snapshots').doc(settlementId).set({ data: legacy });
  const rows = (await h.db.collection('history_chunks').where({ settlementId }).get()).data;
  for (const r of rows) await h.db.collection('history_chunks').doc(r._id).remove();

  const detail = await h.act('A', 'history.detail', { roomId: room.roomId });
  assert.strictEqual(detail.available, true);
  assert.strictEqual(detail.snapshot.records.length, 1);
  assert.strictEqual(detail.snapshot.records[0].id, 'legacy_r1');
  assert.deepStrictEqual(detail.snapshot.batches, []);
});

test('CR-12 分块缺失：降级为摘要且不抛错', async () => {
  const { h, room } = await roomWithPays(1);
  const settlementId = await settleAll(h, room.roomId);
  const summaryDoc = await h.snapshot(settlementId);

  await h.db.collection('history_chunks').doc(`${settlementId}_r000`).remove();

  const detail = await h.act('A', 'history.detail', { roomId: room.roomId });
  assert.strictEqual(detail.available, false);
  assert.deepStrictEqual(detail.summary, {
    roomCode: room.code,
    settledAt: summaryDoc.settledAt,
    playerCount: 2,
    myNetScore: -1
  });
  assert.ok(!('snapshot' in detail));
});

test('CR-12 已结算解散后历史明细仍可读（purge 不删 history_chunks）', async () => {
  const { h, room } = await roomWithPays(401);
  const settlementId = await settleAll(h, room.roomId);

  const dis = await h.act('A', 'room.dissolveRequest', { roomId: room.roomId });
  assert.strictEqual(dis.kind, 'owner_settled');
  assert.strictEqual((await h.room(room.roomId)).isDeleted, true);
  // 实时数据已物理清空，但分块与摘要必须存活
  assert.deepStrictEqual((await h.db.collection('records').where({ roomId: room.roomId }).get()).data, []);
  assert.strictEqual((await h.db.collection('history_chunks').where({ settlementId }).get()).data.length, 3);

  const detail = await h.act('A', 'history.detail', { roomId: room.roomId });
  assert.strictEqual(detail.available, true);
  assert.strictEqual(detail.snapshot.records.length, 401);
});
