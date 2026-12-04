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