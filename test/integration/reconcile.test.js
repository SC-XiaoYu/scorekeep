'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { createHarness } = require('../helpers/harness');

async function submit(h, user, roomId, direction, amount) {
  return h.act(user, 'record.unspecifiedSubmit', { roomId, direction, amount });
}

function normalize(batch) {
  if (batch.status === 'balanced') return 'balanced';
  if (batch.status === 'cancelled') return batch.diff === 0 ? 'balanced' : 'unbalanced';
  return 'empty';
}
async function reconcile(h, roomId, batchId, user) {
  const out = await h.act(user || 'A', 'batch.reconcile', { roomId, batchId, trigger: 'manual' });
  if (out.result !== 'already_closed') return out;
  const b = (await h.batches(roomId)).find((x) => x._id === batchId);
  return { result: normalize(b), applied: true, auto: true, creditTotal: b.creditTotal, debitTotal: b.debitTotal, diff: b.diff };
}

test('对账例1：A应收50 + B应付50 + C无输赢 → 账平，A+50/B-50/C0', async () => {
  const h = createHarness();
  const room = await h.threePlayerRoom();
  const a = await submit(h, 'A', room.roomId, 'credit', 50);
  await submit(h, 'B', room.roomId, 'debit', 50);
  const before = await h.netScores(room.roomId);
  assert.deepStrictEqual(before, { A: 0, B: 0, C: 0 }, '待对账不计净分');

  // C 点无输赢后，在线玩家全部响应 → 自动对账
  const noWinOut = await h.act('C', 'record.noWin', { roomId: room.roomId, batchId: a.batchId });
  assert.strictEqual(noWinOut.autoReconciled, true);
  const out = await reconcile(h, room.roomId, a.batchId);
  assert.strictEqual(out.result, 'balanced');

  const scores = await h.netScores(room.roomId);
  assert.strictEqual(scores.A, 50);
  assert.strictEqual(scores.B, -50);
  assert.strictEqual(scores.C, 0);
  assert.strictEqual(await h.sum(room.roomId), 0);

  const records = await h.records(room.roomId);
  assert.ok(records.every((r) => r.status === 'effective'));
  const batch = (await h.batches(room.roomId))[0];
  assert.strictEqual(batch.status, 'balanced');
  assert.deepStrictEqual(batch.matchings.map((m) => [m.fromOpenid, m.toOpenid, m.amount]), [['B', 'A', 50]]);

  const roomAfter = await h.room(room.roomId);
  assert.strictEqual(roomAfter.activeBatchId, null);
  assert.strictEqual(roomAfter.pending.batch, null);
});

test('对账例2：A应收50 + B应付20 + C无输赢 → 账不平，整批撤销且净分不变', async () => {
  const h = createHarness();
  const room = await h.threePlayerRoom();
  const a = await submit(h, 'A', room.roomId, 'credit', 50);
  await submit(h, 'B', room.roomId, 'debit', 20);
  await h.act('C', 'record.noWin', { roomId: room.roomId, batchId: a.batchId });

  const out = await reconcile(h, room.roomId, a.batchId);
  assert.strictEqual(out.result, 'unbalanced');
  assert.strictEqual(out.diff, 30);

  const scores = await h.netScores(room.roomId);
  assert.deepStrictEqual(scores, { A: 0, B: 0, C: 0 });
  const records = await h.records(room.roomId);
  assert.ok(records.every((r) => r.status === 'unbalanced_cancelled'));
  const batch = (await h.batches(room.roomId))[0];
  assert.strictEqual(batch.status, 'cancelled');
  assert.strictEqual(batch.diff, 30);
  assert.strictEqual((await h.room(room.roomId)).activeBatchId, null);
});

test('对账例3：A应付50 + B应收50 + C应收50 → 账不平', async () => {
  const h = createHarness();
  const room = await h.threePlayerRoom();
  const a = await submit(h, 'A', room.roomId, 'debit', 50);
  await submit(h, 'B', room.roomId, 'credit', 50);
  await submit(h, 'C', room.roomId, 'credit', 50);
  const out = await reconcile(h, room.roomId, a.batchId);
  assert.strictEqual(out.result, 'unbalanced');
  assert.deepStrictEqual(await h.netScores(room.roomId), { A: 0, B: 0, C: 0 });
});

test('对账例4：A应付50 + B应收50 + C无输赢 → 账平，A-50/B+50/C0', async () => {
  const h = createHarness();
  const room = await h.threePlayerRoom();
  const a = await submit(h, 'A', room.roomId, 'debit', 50);
  await submit(h, 'B', room.roomId, 'credit', 50);
  await h.act('C', 'record.noWin', { roomId: room.roomId, batchId: a.batchId });
  const out = await reconcile(h, room.roomId, a.batchId);
  assert.strictEqual(out.result, 'balanced');
  const scores = await h.netScores(room.roomId);
  assert.strictEqual(scores.A, -50);
  assert.strictEqual(scores.B, 50);
  assert.strictEqual(scores.C, 0);
});

test('每人每批一笔：重复提交被拒绝，修改（替换）只保留一笔', async () => {
  const h = createHarness();
  const room = await h.threePlayerRoom();
  const a = await submit(h, 'A', room.roomId, 'credit', 50);
  await assert.rejects(
    () => submit(h, 'A', room.roomId, 'credit', 10),
    (e) => e.code === 'ERR_BATCH_ALREADY_INPUT'
  );
  const edited = await h.act('A', 'record.unspecifiedSubmit', {
    roomId: room.roomId,
    direction: 'debit',
    amount: 30,
    replaceRecordId: a.recordId
  });
  assert.strictEqual(edited.batchId, a.batchId);
  const batch = (await h.batches(room.roomId))[0];
  assert.strictEqual(batch.entries.length, 1);
  assert.strictEqual(batch.entries[0].direction, 'debit');
  assert.strictEqual(batch.entries[0].amount, 30);
  assert.strictEqual(batch.creditTotal, 0);
  assert.strictEqual(batch.debitTotal, 30);
  const records = await h.records(room.roomId);
  const old = records.find((r) => r._id === a.recordId);
  assert.strictEqual(old.status, 'cancelled');
});

test('撤回本人输入：最后一人撤回后空批自动关闭，净分不变', async () => {
  const h = createHarness();
  const room = await h.threePlayerRoom();
  const a = await submit(h, 'A', room.roomId, 'credit', 50);
  await submit(h, 'B', room.roomId, 'debit', 50);
  const out = await h.act('A', 'record.unspecifiedWithdraw', { roomId: room.roomId, batchId: a.batchId });
  assert.strictEqual(out.closed, false);
  await h.act('B', 'record.unspecifiedWithdraw', { roomId: room.roomId, batchId: a.batchId });
  const roomAfter = await h.room(room.roomId);
  assert.strictEqual(roomAfter.activeBatchId, null);
  assert.strictEqual(roomAfter.pending.batch, null);
  const batch = (await h.batches(room.roomId))[0];
  assert.strictEqual(batch.status, 'cancelled');
  assert.strictEqual(batch.closeTrigger, 'empty');
  assert.deepStrictEqual(await h.netScores(room.roomId), { A: 0, B: 0, C: 0 });
});

test('重新输入：整批取消，记录不回退净分', async () => {
  const h = createHarness();
  const room = await h.threePlayerRoom();
  const a = await submit(h, 'A', room.roomId, 'credit', 50);
  await submit(h, 'B', room.roomId, 'debit', 50);
  await h.act('C', 'batch.reinput', { roomId: room.roomId, batchId: a.batchId });
  const records = await h.records(room.roomId);
  assert.ok(records.every((r) => r.status === 'cancelled' && r.cancelReason === 'reinput'));
  assert.strictEqual((await h.room(room.roomId)).activeBatchId, null);
  assert.deepStrictEqual(await h.netScores(room.roomId), { A: 0, B: 0, C: 0 });
});

test('自动对账：所有在线玩家已响应且至少 2 人提交金额', async () => {
  const h = createHarness();
  const room = await h.act('A', 'room.create', { settleMode: 'score' });
  await h.act('B', 'room.join', { code: room.code });
  const a = await submit(h, 'A', room.roomId, 'credit', 40);
  // B 提交后应触发自动对账（在线仅 A/B，均已响应）
  const bOut = await submit(h, 'B', room.roomId, 'debit', 40);
  assert.strictEqual(bOut.autoReconciled, true);
  const scores = await h.netScores(room.roomId);
  assert.strictEqual(scores.A, 40);
  assert.strictEqual(scores.B, -40);
  const batch = (await h.batches(room.roomId)).find((x) => x._id === a.batchId);
  assert.strictEqual(batch.status, 'balanced');
});

test('仅 1 人提交金额时不会自动对账（门槛②）', async () => {
  const h = createHarness();
  const room = await h.threePlayerRoom();
  const a = await submit(h, 'A', room.roomId, 'credit', 40);
  const bOut = await h.act('B', 'record.noWin', { roomId: room.roomId, batchId: a.batchId });
  const cOut = await h.act('C', 'record.noWin', { roomId: room.roomId, batchId: a.batchId });
  assert.strictEqual(bOut.autoReconciled || false, false);
  assert.strictEqual(cOut.autoReconciled || false, false);
  assert.strictEqual((await h.room(room.roomId)).activeBatchId, a.batchId);
});

test('批次详情：参与人状态与合计', async () => {
  const h = createHarness();
  const room = await h.threePlayerRoom();
  const a = await submit(h, 'A', room.roomId, 'credit', 50);
  await h.act('C', 'record.noWin', { roomId: room.roomId, batchId: a.batchId });
  const view = await h.act('A', 'batch.get', { roomId: room.roomId, batchId: a.batchId });
  assert.strictEqual(view.status, 'collecting');
  assert.strictEqual(view.creditTotal, 50);
  assert.strictEqual(view.debitTotal, 0);
  const byId = {};
  for (const p of view.participants) byId[p.openid] = p;
  assert.strictEqual(byId.A.state, 'input');
  assert.strictEqual(byId.C.state, 'no_win');
  assert.strictEqual(byId.B.state, 'waiting');
  assert.strictEqual(byId.A.isMe, true);
});

test('对账幂等：重复对账返回 already_closed，不重复计分', async () => {
  const h = createHarness();
  const room = await h.threePlayerRoom();
  const a = await submit(h, 'A', room.roomId, 'credit', 50);
  await submit(h, 'B', room.roomId, 'debit', 50);
  await reconcile(h, room.roomId, a.batchId);
  const again = await h.act('A', 'batch.reconcile', { roomId: room.roomId, batchId: a.batchId, trigger: 'manual' });
  assert.strictEqual(again.result, 'already_closed');
  const scores = await h.netScores(room.roomId);
  assert.strictEqual(scores.A, 50);
  assert.strictEqual(scores.B, -50);
});

test('立即对账：只有发起人输入时被拒绝，其他用户输入后可对账', async () => {
  const h = createHarness();
  const room = await h.threePlayerRoom();
  const a = await h.act('A', 'record.unspecifiedSubmit', { roomId: room.roomId, direction: 'debit', amount: 10 });
  await assert.rejects(
    () => h.act('A', 'batch.reconcile', { roomId: room.roomId, batchId: a.batchId, trigger: 'manual' }),
    (e) => e.code === 'ERR_BATCH_NEED_OTHER_INPUT'
  );
  await h.act('B', 'record.unspecifiedSubmit', { roomId: room.roomId, direction: 'credit', amount: 10 });
  const out = await h.act('A', 'batch.reconcile', { roomId: room.roomId, batchId: a.batchId, trigger: 'manual' });
  assert.strictEqual(out.result, 'balanced');
});