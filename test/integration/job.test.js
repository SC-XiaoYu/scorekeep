'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { createHarness } = require('../helpers/harness');

const batchTask = require('../../cloudfunctions/job-timer/tasks/batch');
const revokeTask = require('../../cloudfunctions/job-timer/tasks/revoke');
const lifecycleTask = require('../../cloudfunctions/job-timer/tasks/lifecycle');
const settleTask = require('../../cloudfunctions/job-timer/tasks/settle');

function ctxOf(h) {
  return { db: h.db, now: h.now };
}

test('J-1 批次超时：30 秒到点自动对账（账不平整批撤销）', async () => {
  const h = createHarness();
  const room = await h.act('A', 'room.create', { settleMode: 'score' });
  await h.act('B', 'room.join', { code: room.code });
  await h.act('A', 'record.unspecifiedSubmit', { roomId: room.roomId, direction: 'credit', amount: 50 });
  h.advance(33000);
  const out = await batchTask.run(ctxOf(h));
  assert.strictEqual(out.J1, 1);
  const batch = (await h.batches(room.roomId))[0];
  assert.strictEqual(batch.status, 'cancelled');
  assert.strictEqual(batch.diff, 50);
  assert.strictEqual((await h.room(room.roomId)).activeBatchId, null);
  assert.deepStrictEqual(await h.netScores(room.roomId), { A: 0, B: 0 });
});

test('J-5 / J-6：结算 24 小时超时回进行中，72 小时强制删除', async () => {
  const h = createHarness();
  const room = await h.act('A', 'room.create', { settleMode: 'score' });
  await h.act('B', 'room.join', { code: room.code });
  const st = await h.act('A', 'settle.request', { roomId: room.roomId });
  h.advance(24 * 3600000 + 1000);
  const out = await settleTask.run(ctxOf(h));
  assert.strictEqual(out.J5, 1);
  const settlement = (await h.db.collection('settlements').doc(st.settlementId).get()).data;
  assert.strictEqual(settlement.status, 'expired');
  let roomDoc = await h.room(room.roomId);
  assert.strictEqual(roomDoc.status, 'playing');
  assert.ok(roomDoc.forceDeleteAt);

  h.setNow(roomDoc.forceDeleteAt + 1000);
  const out2 = await lifecycleTask.run(ctxOf(h));
  assert.ok(out2.J6 >= 1);
  roomDoc = await h.room(room.roomId);
  assert.strictEqual(roomDoc.isDeleted, true);
  assert.strictEqual(roomDoc.disbandReason, 'settle_timeout_72h');
});

test('J-7 24 小时无人在线 → 自动解散', async () => {
  const h = createHarness();
  const room = await h.act('A', 'room.create', { settleMode: 'score' });
  await h.act('B', 'room.join', { code: room.code });
  await h.act('A', 'room.leave', { roomId: room.roomId });
  await h.act('B', 'room.leave', { roomId: room.roomId });
  h.advance(24 * 3600000 + 1000);
  const out = await lifecycleTask.run(ctxOf(h));
  assert.strictEqual(out.J7, 1);
  const roomDoc = await h.room(room.roomId);
  assert.strictEqual(roomDoc.isDeleted, true);
  assert.strictEqual(roomDoc.disbandReason, 'auto_no_online');
  assert.strictEqual(roomDoc.renewState, 'none');
});

test('J-8 / J-9 / J-10：24 小时发起续期 → 超时 → 48 小时强制解散', async () => {
  const h = createHarness();
  const room = await h.act('A', 'room.create', { settleMode: 'score' });
  await h.act('B', 'room.join', { code: room.code });
  // 到期前 1 分钟仍有心跳 → 在线，触发续期而非回收
  h.advance(24 * 3600000 - 60000);
  await h.act('A', 'room.heartbeat', { roomId: room.roomId, page: 'room' });
  await h.act('B', 'room.heartbeat', { roomId: room.roomId, page: 'room' });
  h.advance(61000);
  const out8 = await lifecycleTask.run(ctxOf(h));
  assert.strictEqual(out8.J8, 1);
  let roomDoc = await h.room(room.roomId);
  assert.strictEqual(roomDoc.renewState, 'pending');
  assert.deepStrictEqual([...roomDoc.pending.renew.requiredOpenids].sort(), ['A', 'B']);

  const beforeRenew = await h.room(room.roomId);
  const accepted = await h.act('A', 'room.renewRespond', { roomId: room.roomId, accept: true });
  assert.strictEqual(accepted.status, 'pending');
  const passed = await h.act('B', 'room.renewRespond', { roomId: room.roomId, accept: true });
  assert.strictEqual(passed.status, 'passed');
  roomDoc = await h.room(room.roomId);
  assert.strictEqual(roomDoc.renewState, 'passed');
  assert.strictEqual(roomDoc.expiresAt, beforeRenew.expiresAt + 24 * 3600000);
  assert.strictEqual(roomDoc.hardExpiresAt, roomDoc.expiresAt + 24 * 3600000);
});

test('J-9 续期超时视为不续期，48 小时强制解散', async () => {
  const h = createHarness();
  const room = await h.act('A', 'room.create', { settleMode: 'score' });
  await h.act('B', 'room.join', { code: room.code });
  h.advance(24 * 3600000 - 60000);
  await h.act('A', 'room.heartbeat', { roomId: room.roomId, page: 'room' });
  await h.act('B', 'room.heartbeat', { roomId: room.roomId, page: 'room' });
  h.advance(61000);
  await lifecycleTask.run(ctxOf(h));
  h.advance(31 * 60000);
  const out9 = await lifecycleTask.run(ctxOf(h));
  assert.strictEqual(out9.J9, 1);
  let roomDoc = await h.room(room.roomId);
  assert.strictEqual(roomDoc.renewState, 'failed');
  h.setNow(roomDoc.hardExpiresAt + 1000);
  const out10 = await lifecycleTask.run(ctxOf(h));
  assert.strictEqual(out10.J10, 1);
  roomDoc = await h.room(room.roomId);
  assert.strictEqual(roomDoc.disbandReason, 'force_48h');
});

test('J-3 撤回 10 分钟超时 / J-4 解散投票超时 / J-17 jobs 清理', async () => {
  const h = createHarness();
  const room = await h.act('A', 'room.create', { settleMode: 'score' });
  await h.act('B', 'room.join', { code: room.code });
  await h.act('C', 'room.join', { code: room.code });
  const rec = await h.act('A', 'record.pay', { roomId: room.roomId, toOpenid: 'B', amount: 10 });
  const req = await h.act('A', 'revoke.request', { roomId: room.roomId, targetType: 'record', targetId: rec.recordId });
  h.advance(11 * 60000);
  let out = await revokeTask.run(ctxOf(h));
  assert.strictEqual(out.J3, 1);
  const revokeDoc = (await h.db.collection('revoke_requests').doc(req.revokeId).get()).data;
  assert.strictEqual(revokeDoc.status, 'expired');
  assert.strictEqual((await h.room(room.roomId)).pending.revoke, null);

  // 心跳保持在线，确保解散进入投票而非「仅房主在线」直接通过
  await h.act('A', 'room.heartbeat', { roomId: room.roomId, page: 'room' });
  await h.act('B', 'room.heartbeat', { roomId: room.roomId, page: 'room' });
  await h.act('C', 'room.heartbeat', { roomId: room.roomId, page: 'room' });
  const dis = await h.act('A', 'room.dissolveRequest', { roomId: room.roomId });
  h.advance(6 * 60000);
  out = await revokeTask.run(ctxOf(h));
  assert.strictEqual(out.J4, 1);
  const disDoc = (await h.db.collection('dissolves').doc(dis.dissolveId).get()).data;
  assert.strictEqual(disDoc.status, 'failed');
  const roomDoc = await h.room(room.roomId);
  assert.strictEqual(roomDoc.status, 'playing');
  assert.ok(roomDoc.ownerDissolveCooldownUntil > h.now());

  await h.db.collection('jobs').doc('job_X_1').set({
    data: { task: 'J-1', at: 1, expireAt: h.now() - 1 }
  });
  out = await revokeTask.run(ctxOf(h));
  assert.ok(out.J17 >= 1);
  const jobs = (await h.db.collection('jobs').where({}).get()).data;
  assert.strictEqual(jobs.length, 0);
});

test('J-11 历史 7 天清理 / J-13 tombstone 30 天物理删除', async () => {
  const h = createHarness();
  const room = await h.act('A', 'room.create', { settleMode: 'score' });
  await h.act('B', 'room.join', { code: room.code });
  await h.act('A', 'record.pay', { roomId: room.roomId, toOpenid: 'B', amount: 10 });
  const st = await h.act('A', 'settle.request', { roomId: room.roomId });
  await h.act('B', 'settle.respond', { roomId: room.roomId, settlementId: st.settlementId, accept: true });
  assert.strictEqual((await h.db.collection('history_snapshots').where({ roomId: room.roomId }).get()).data.length, 1);

  h.advance(8 * 86400000);
  const out = await settleTask.run(ctxOf(h));
  assert.ok(out.J11 >= 1);
  assert.strictEqual((await h.db.collection('history_snapshots').where({ roomId: room.roomId }).get()).data.length, 0);

  const dis = await h.act('A', 'room.dissolveRequest', { roomId: room.roomId });
  assert.strictEqual(dis.kind, 'owner_settled');
  h.advance(31 * 86400000);
  const out2 = await lifecycleTask.run(ctxOf(h));
  assert.ok(out2.J13 >= 1);
  await assert.rejects(() => h.db.collection('rooms').doc(room.roomId).get());
});

test('J-2 对账应用续跑：阶段 1 已落结果但未应用时继续推进', async () => {
  const h = createHarness();
  const room = await h.threePlayerRoom();
  await h.act('A', 'record.unspecifiedSubmit', { roomId: room.roomId, direction: 'credit', amount: 40 });
  await h.act('B', 'record.unspecifiedSubmit', { roomId: room.roomId, direction: 'debit', amount: 40 });
  const batch = (await h.batches(room.roomId))[0];
  assert.strictEqual(batch.status, 'collecting');

  // 人为模拟阶段 1 完成后崩溃：批次 reconciling + 游标，记录仍 pending_reconcile
  const entries = batch.entries;
  await h.db.collection('batches').doc(batch._id).update({
    data: {
      status: 'reconciling',
      closedAt: h.now(),
      closeTrigger: 'manual',
      creditTotal: 40,
      debitTotal: 40,
      diff: 0,
      matchings: [],
      applyCursor: {
        dir: 'balanced',
        recordIds: entries.map((e) => e.recordId),
        memberOpenids: ['A', 'B'],
        recIdx: 0,
        memIdx: 0
      },
      appliedAt: null
    }
  });

  const out = await batchTask.run(ctxOf(h));
  assert.ok(out.J2 >= 1);
  const after = (await h.batches(room.roomId)).find((b) => b._id === batch._id);
  assert.strictEqual(after.status, 'balanced');
  assert.ok(after.appliedAt);
  const records = await h.records(room.roomId);
  assert.ok(records.every((r) => r.status === 'effective'));
  const scores = await h.netScores(room.roomId);
  assert.strictEqual(scores.A, 40);
  assert.strictEqual(scores.B, -40);
  assert.strictEqual(await h.sum(room.roomId), 0);
  assert.strictEqual((await h.room(room.roomId)).activeBatchId, null);
});
test('J-18 空房兜底：activeCount=0 且无 active 成员时补做 all_left', async () => {
  const h = createHarness();
  const room = await h.act('A', 'room.create', { settleMode: 'score' });
  await h.db.collection('rooms').doc(room.roomId).update({ data: { activeCount: 0 } });
  await h.db.collection('room_members').doc(`${room.roomId}_A`).update({ data: { state: 'left' } });

  const out = await lifecycleTask.run(ctxOf(h));
  assert.strictEqual(out.J18, 1);
  const roomDoc = await h.room(room.roomId);
  assert.strictEqual(roomDoc.isDeleted, true);
  assert.strictEqual(roomDoc.disbandReason, 'all_left');
});
test('J-19 已全票但未定稿的结算会被补跑', async () => {
  const h = createHarness();
  const room = await h.act('A', 'room.create', { settleMode: 'score' });
  await h.act('B', 'room.join', { code: room.code });
  const st = await h.act('A', 'settle.request', { roomId: room.roomId });
  await h.db.collection('settlements').doc(st.settlementId).update({ data: { approvedOpenids: ['B'] } });

  const out = await settleTask.run(ctxOf(h));
  assert.strictEqual(out.J19, 1);
  const roomDoc = await h.room(room.roomId);
  assert.strictEqual(roomDoc.status, 'settled');
  assert.strictEqual((await h.db.collection('settlements').doc(st.settlementId).get()).data.status, 'passed');
});