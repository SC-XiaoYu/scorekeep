'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { createHarness } = require('../helpers/harness');

test('撤回单笔：仅最近一笔可撤，相关人同意后净分回退', async () => {
  const h = createHarness();
  const room = await h.act('A', 'room.create', { settleMode: 'score' });
  await h.act('B', 'room.join', { code: room.code });
  await h.act('A', 'record.pay', { roomId: room.roomId, toOpenid: 'B', amount: 10 });
  h.advance(1000);
  const latest = await h.act('B', 'record.pay', { roomId: room.roomId, toOpenid: 'A', amount: 5 });

  const req = await h.act('A', 'revoke.request', {
    roomId: room.roomId,
    targetType: 'record',
    targetId: latest.recordId
  });
  assert.deepStrictEqual(req.requiredOpenids, ['B']);
  // 撤回待确认：记录仍 effective，净分不回退（D-22）
  const waiting = (await h.records(room.roomId)).find((r) => r._id === latest.recordId);
  assert.strictEqual(waiting.status, 'effective');
  assert.strictEqual((await h.room(room.roomId)).pending.revoke.targetIds[0], latest.recordId);

  const out = await h.act('B', 'revoke.respond', { roomId: room.roomId, revokeId: req.revokeId, accept: true });
  assert.strictEqual(out.status, 'passed');
  const records = await h.records(room.roomId);
  assert.strictEqual(records.find((r) => r._id === latest.recordId).status, 'revoked');
  const scores = await h.netScores(room.roomId);
  assert.strictEqual(scores.A, -10);
  assert.strictEqual(scores.B, 10);
  assert.strictEqual(await h.sum(room.roomId), 0);
  assert.strictEqual((await h.room(room.roomId)).pending.revoke, null);
});

test('撤回校验：非最近一笔 / 有待确认收取 / 相关人离场', async () => {
  const h = createHarness();
  const room = await h.act('A', 'room.create', { settleMode: 'score' });
  await h.act('B', 'room.join', { code: room.code });
  const older = await h.act('A', 'record.pay', { roomId: room.roomId, toOpenid: 'B', amount: 10 });
  h.advance(1000);
  const newest = await h.act('A', 'record.pay', { roomId: room.roomId, toOpenid: 'B', amount: 20 });

  await assert.rejects(
    () => h.act('A', 'revoke.request', { roomId: room.roomId, targetType: 'record', targetId: older.recordId }),
    (e) => e.code === 'ERR_REVOKE_NOT_LATEST'
  );

  // 有待确认收取 → 阻止撤回
  const charge = await h.act('B', 'record.chargeCreate', { roomId: room.roomId, fromOpenid: 'A', amount: 5 });
  await assert.rejects(
    () => h.act('A', 'revoke.request', { roomId: room.roomId, targetType: 'record', targetId: older.recordId }),
    (e) => e.code === 'ERR_PENDING_CHARGE'
  );
  await h.act('B', 'record.chargeCancel', { roomId: room.roomId, recordId: charge.recordId });

  // 相关人离场 → 无法撤回（目标是最近一笔，避免先命中「非最近一笔」）
  await h.act('B', 'room.exit', { roomId: room.roomId });
  await assert.rejects(
    () => h.act('A', 'revoke.request', { roomId: room.roomId, targetType: 'record', targetId: newest.recordId }),
    (e) => e.code === 'ERR_REVOKE_TARGET_LEFT'
  );
});

test('撤回被拒绝：净分与记录不变', async () => {
  const h = createHarness();
  const room = await h.act('A', 'room.create', { settleMode: 'score' });
  await h.act('B', 'room.join', { code: room.code });
  const rec = await h.act('A', 'record.pay', { roomId: room.roomId, toOpenid: 'B', amount: 10 });
  const req = await h.act('A', 'revoke.request', { roomId: room.roomId, targetType: 'record', targetId: rec.recordId });
  const out = await h.act('B', 'revoke.respond', { roomId: room.roomId, revokeId: req.revokeId, accept: false });
  assert.strictEqual(out.status, 'rejected');
  const doc = (await h.records(room.roomId)).find((r) => r._id === rec.recordId);
  assert.strictEqual(doc.status, 'effective');
  assert.strictEqual((await h.netScores(room.roomId)).A, -10);
  assert.strictEqual((await h.room(room.roomId)).pending.revoke, null);
});

test('撤回期间新增记账 → 撤回请求自动取消', async () => {
  const h = createHarness();
  const room = await h.act('A', 'room.create', { settleMode: 'score' });
  await h.act('B', 'room.join', { code: room.code });
  const rec = await h.act('A', 'record.pay', { roomId: room.roomId, toOpenid: 'B', amount: 10 });
  const req = await h.act('A', 'revoke.request', { roomId: room.roomId, targetType: 'record', targetId: rec.recordId });
  h.advance(1000);
  await h.act('B', 'record.pay', { roomId: room.roomId, toOpenid: 'A', amount: 3 });

  const revokeDoc = (await h.db.collection('revoke_requests').doc(req.revokeId).get()).data;
  assert.strictEqual(revokeDoc.status, 'cancelled');
  assert.strictEqual(revokeDoc.resolveReason, 'new_record');
  const roomDoc = await h.room(room.roomId);
  assert.strictEqual(roomDoc.pending.revoke, null);
  assert.strictEqual(roomDoc.activeRevokeId, null);
  const scores = await h.netScores(room.roomId);
  assert.strictEqual(scores.A, -7);
  assert.strictEqual(scores.B, 7);
});

test('撤回整批：账平批次整批回退，匹配作废但净分守恒', async () => {
  const h = createHarness();
  const room = await h.threePlayerRoom();
  await h.act('A', 'record.unspecifiedSubmit', { roomId: room.roomId, direction: 'credit', amount: 30 });
  const b = await h.act('B', 'record.unspecifiedSubmit', { roomId: room.roomId, direction: 'debit', amount: 20 });
  await h.act('C', 'record.unspecifiedSubmit', { roomId: room.roomId, direction: 'debit', amount: 10 });
  const batch = (await h.batches(room.roomId))[0];
  assert.strictEqual(batch.status, 'balanced');
  assert.strictEqual(await h.sum(room.roomId), 0);
  assert.strictEqual(
    (await h.netScores(room.roomId)).A,
    30,
    'A 应收 30 但应付 30 中的 10 由 C 承担，净分 +30'
  );

  const req = await h.act('A', 'revoke.request', {
    roomId: room.roomId,
    targetType: 'batch',
    targetId: batch._id
  });
  assert.deepStrictEqual(req.requiredOpenids.sort(), ['B', 'C']);
  await h.act('B', 'revoke.respond', { roomId: room.roomId, revokeId: req.revokeId, accept: true });
  const roomDoc = await h.room(room.roomId);
  assert.strictEqual(roomDoc.pending.revoke.approvedOpenids.length, 1);
  await h.act('C', 'revoke.respond', { roomId: room.roomId, revokeId: req.revokeId, accept: true });

  const records = await h.records(room.roomId);
  assert.ok(records.every((r) => r.status === 'revoked'));
  assert.deepStrictEqual(await h.netScores(room.roomId), { A: 0, B: 0, C: 0 });
  assert.strictEqual(await h.sum(room.roomId), 0);
  const batchAfter = (await h.batches(room.roomId)).find((x) => x._id === batch._id);
  assert.strictEqual(batchAfter.status, 'balanced');
});

test('撤回发起人可主动取消', async () => {
  const h = createHarness();
  const room = await h.act('A', 'room.create', { settleMode: 'score' });
  await h.act('B', 'room.join', { code: room.code });
  const rec = await h.act('A', 'record.pay', { roomId: room.roomId, toOpenid: 'B', amount: 10 });
  const req = await h.act('A', 'revoke.request', { roomId: room.roomId, targetType: 'record', targetId: rec.recordId });
  const out = await h.act('A', 'revoke.cancel', { roomId: room.roomId, revokeId: req.revokeId });
  assert.strictEqual(out.status, 'cancelled');
  const doc = (await h.records(room.roomId)).find((r) => r._id === rec.recordId);
  assert.strictEqual(doc.status, 'effective');
  assert.strictEqual((await h.room(room.roomId)).pending.revoke, null);
});

test('撤回期间发起收取：撤回取消且 pending.charge 与 revoke 不互相覆盖', async () => {
  const h = createHarness();
  const room = await h.act('A', 'room.create', { settleMode: 'score' });
  await h.act('B', 'room.join', { code: room.code });
  const rec = await h.act('A', 'record.pay', { roomId: room.roomId, toOpenid: 'B', amount: 10 });
  const req = await h.act('A', 'revoke.request', { roomId: room.roomId, targetType: 'record', targetId: rec.recordId });
  await h.act('B', 'record.chargeCreate', { roomId: room.roomId, fromOpenid: 'A', amount: 5 });

  const revokeDoc = (await h.db.collection('revoke_requests').doc(req.revokeId).get()).data;
  assert.strictEqual(revokeDoc.status, 'cancelled');
  const roomDoc = await h.room(room.roomId);
  assert.strictEqual(roomDoc.pending.revoke, null, '撤回摘要必须被清空');
  assert.strictEqual(roomDoc.pending.charge.count, 1, '收取摘要必须保留');
  assert.strictEqual(roomDoc.activeRevokeId, null);
});

test('撤回期间提交不指定收付：撤回取消且批次摘要保留', async () => {
  const h = createHarness();
  const room = await h.act('A', 'room.create', { settleMode: 'score' });
  await h.act('B', 'room.join', { code: room.code });
  const rec = await h.act('A', 'record.pay', { roomId: room.roomId, toOpenid: 'B', amount: 10 });
  const req = await h.act('A', 'revoke.request', { roomId: room.roomId, targetType: 'record', targetId: rec.recordId });
  await h.act('B', 'record.unspecifiedSubmit', { roomId: room.roomId, direction: 'debit', amount: 10 });

  const revokeDoc = (await h.db.collection('revoke_requests').doc(req.revokeId).get()).data;
  assert.strictEqual(revokeDoc.status, 'cancelled');
  const roomDoc = await h.room(room.roomId);
  assert.strictEqual(roomDoc.pending.revoke, null);
  assert.ok(roomDoc.pending.batch && roomDoc.pending.batch.batchId);
  assert.ok(roomDoc.activeBatchId);
});

// ── S1：撤回确认对象口径（只发给积分会变动的玩家）回归锁

test('I-RV1 回归锁：3 人房 A 付 10 分 → B，A 发起撤回，确认对象恰为 B', async () => {
  const h = createHarness();
  const room = await h.threePlayerRoom();
  const rec = await h.act('A', 'record.pay', { roomId: room.roomId, toOpenid: 'B', amount: 10 });
  const req = await h.act('A', 'revoke.request', { roomId: room.roomId, targetType: 'record', targetId: rec.recordId });

  assert.deepStrictEqual(req.requiredOpenids, ['B']);
  assert.ok(req.requiredOpenids.indexOf('C') < 0, '未参与本笔的 C 不应被要求确认');
  const pending = (await h.room(room.roomId)).pending.revoke;
  assert.deepStrictEqual(pending.requiredOpenids, ['B']);
  assert.deepStrictEqual(pending.affected.map((x) => x.openid).sort(), ['A', 'B']);
});

test('I-RV2 4 人批次：D 申报无输赢，D ∉ requiredOpenids 且 ∉ affected；D 离场不阻塞撤回入口', async () => {
  const h = createHarness();
  const room = await h.threePlayerRoom();
  await h.act('D', 'room.join', { code: room.code });
  await h.act('A', 'record.unspecifiedSubmit', { roomId: room.roomId, direction: 'credit', amount: 30 });
  await h.act('B', 'record.unspecifiedSubmit', { roomId: room.roomId, direction: 'debit', amount: 20 });
  await h.act('C', 'record.unspecifiedSubmit', { roomId: room.roomId, direction: 'debit', amount: 10 });
  await h.act('D', 'record.noWin', { roomId: room.roomId });

  const batch = (await h.batches(room.roomId))[0];
  assert.strictEqual(batch.status, 'balanced', '4 人全部响应后应自动账平');
  assert.deepStrictEqual(batch.noWinOpenids, ['D']);

  // 零影响玩家 D 离场：guard 入口口径与撤回确认一致，不再阻塞（已知口径变化登记见报告）
  await h.act('D', 'room.exit', { roomId: room.roomId });
  const view = await h.act('A', 'room.get', { roomId: room.roomId });
  assert.strictEqual(view.permissions.canRevoke, true, '零影响玩家离场后撤回入口仍应可用');

  const req = await h.act('A', 'revoke.request', { roomId: room.roomId, targetType: 'batch', targetId: batch._id });
  assert.deepStrictEqual(req.requiredOpenids.sort(), ['B', 'C']);
  assert.ok(req.requiredOpenids.indexOf('D') < 0, 'D 无需确认');
  assert.ok(req.affected.every((x) => x.openid !== 'D'), 'D 不在 affected');

  const pending = (await h.room(room.roomId)).pending.revoke;
  assert.ok(pending.requiredOpenids.indexOf('D') < 0, 'pending.revoke.requiredOpenids 不含 D');
  assert.ok(pending.affected.every((x) => x.openid !== 'D'), 'pending.revoke.affected 不含 D');
});

test('I-RV3 pending.revoke 含 unitAt/unitAmount/affected：unitAmount 为 Σ正 delta，文案含时间与金额', async () => {
  const h = createHarness();
  const room = await h.threePlayerRoom();
  await h.act('D', 'room.join', { code: room.code });
  await h.act('A', 'record.unspecifiedSubmit', { roomId: room.roomId, direction: 'credit', amount: 30 });
  await h.act('B', 'record.unspecifiedSubmit', { roomId: room.roomId, direction: 'debit', amount: 20 });
  await h.act('C', 'record.unspecifiedSubmit', { roomId: room.roomId, direction: 'debit', amount: 10 });
  await h.act('D', 'record.noWin', { roomId: room.roomId });
  const batch = (await h.batches(room.roomId))[0];

  const req = await h.act('A', 'revoke.request', { roomId: room.roomId, targetType: 'batch', targetId: batch._id });
  // 响应体同步带展示载荷（发起后 toast/文案可用）
  assert.strictEqual(req.unitAmount, 30);
  assert.strictEqual(req.unitAt, batch.closedAt);
  assert.strictEqual(typeof req.unitAt, 'number');

  const pending = (await h.room(room.roomId)).pending.revoke;
  assert.strictEqual(pending.unitAmount, 30, 'unitAmount = Σ正 delta（= 批次 creditTotal）');
  assert.strictEqual(pending.unitAt, batch.closedAt, 'unitAt 为对账时间毫秒时间戳');
  const byOpenid = {};
  for (const item of pending.affected) byOpenid[item.openid] = item.delta;
  assert.strictEqual(byOpenid.A, -30, 'A 原应收 30 → 撤回后 -30');
  assert.strictEqual(byOpenid.B, 20);
  assert.strictEqual(byOpenid.C, 10);
  assert.ok(!('D' in byOpenid));
  assert.ok(/12:00/.test(pending.unitLabel), `unitLabel 应含对账时间：${pending.unitLabel}`);
  assert.ok(/30 分/.test(pending.unitLabel), `unitLabel 应含合计金额：${pending.unitLabel}`);
  assert.ok(!/[元¥$]/.test(pending.unitLabel), 'unitLabel 不得含元/¥/$');
});

test('I-RV4 第三方发起：C 发起撤回，确认对象含 A、B 双方（PRD 4.8.3），respond 仍按 req.requiredOpenids 判权', async () => {
  const h = createHarness();
  const room = await h.threePlayerRoom();
  const rec = await h.act('A', 'record.pay', { roomId: room.roomId, toOpenid: 'B', amount: 10 });
  const req = await h.act('C', 'revoke.request', { roomId: room.roomId, targetType: 'record', targetId: rec.recordId });

  assert.deepStrictEqual(req.requiredOpenids.sort(), ['A', 'B']);
  const pending = (await h.room(room.roomId)).pending.revoke;
  assert.deepStrictEqual(pending.requiredOpenids.sort(), ['A', 'B']);

  // 投票按请求落库的 requiredOpenids 判权（不重算）：A 同意后仍待 B
  const afterA = await h.act('A', 'revoke.respond', { roomId: room.roomId, revokeId: req.revokeId, accept: true });
  assert.strictEqual(afterA.status, 'pending');
  const pending2 = (await h.room(room.roomId)).pending.revoke;
  assert.deepStrictEqual(pending2.requiredOpenids.sort(), ['A', 'B']);
  const afterB = await h.act('B', 'revoke.respond', { roomId: room.roomId, revokeId: req.revokeId, accept: true });
  assert.strictEqual(afterB.status, 'passed');
  const doc = (await h.records(room.roomId)).find((r) => r._id === rec.recordId);
  assert.strictEqual(doc.status, 'revoked');
  assert.strictEqual(await h.sum(room.roomId), 0);
});

// ── T16（必改 1）：D3 豁免收窄 —— 单元退化为「单条带 batchId 的记录」时必须拒绝

test('D3 收窄：账平批次文档缺失导致单元退化 → 撤回被拒且不残留 pending.revoke', async () => {
  const h = createHarness();
  const room = await h.threePlayerRoom();
  await h.act('A', 'record.unspecifiedSubmit', { roomId: room.roomId, direction: 'credit', amount: 100 });
  await h.act('B', 'record.unspecifiedSubmit', { roomId: room.roomId, direction: 'debit', amount: 60 });
  await h.act('C', 'record.unspecifiedSubmit', { roomId: room.roomId, direction: 'debit', amount: 40 });
  const batch = (await h.batches(room.roomId))[0];
  assert.strictEqual(batch.status, 'balanced');

  const scoresBefore = await h.netScores(room.roomId);
  const recordsBefore = await h.records(room.roomId);
  const latestRecord = recordsBefore[0]; // seq 倒序：最新一笔
  assert.strictEqual(latestRecord.batchId, batch._id);

  // 模拟 listBatches 截断 / 批次文档缺失：latestUnit 从 batch 退化为单条 record 单元
  await h.db.collection('batches').doc(batch._id).remove();

  await assert.rejects(
    () =>
      h.act('A', 'revoke.request', {
        roomId: room.roomId,
        targetType: 'record',
        targetId: latestRecord._id
      }),
    (e) => e.code === 'ERR_STATE_DRIFT' && e.detail && e.detail.reason === 'revoke_unit_in_batch'
  );

  // 关键：拒绝发生在落地之前 —— 记录仍 effective、净分未动、pending.revoke 无残留
  const roomDoc = await h.room(room.roomId);
  assert.strictEqual(roomDoc.pending.revoke, null, '被拒绝的撤回不得残留 pending.revoke');
  assert.strictEqual(roomDoc.activeRevokeId, null);
  assert.deepStrictEqual(await h.netScores(room.roomId), scoresBefore, '净分不得回退');
  const recordsAfter = await h.records(room.roomId);
  assert.ok(recordsAfter.every((r) => r.status === 'effective'), '记录不得被标记 revoked');
  const revokes = (await h.db.collection('revoke_requests').where({ roomId: room.roomId }).get()).data || [];
  assert.strictEqual(revokes.length, 0, '不得留下 revoke_requests 文档（否则 job-timer 会永久重试）');
});
