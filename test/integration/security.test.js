'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { createHarness } = require('../helpers/harness');
const { completeSettlement, signShareToken, verifyShareToken } = require('../../cloudfunctions/app-api/lib/snapshot');
const { applyBatchResult } = require('../../cloudfunctions/app-api/lib/apply');
const { buildRoomView } = require('../../cloudfunctions/app-api/lib/view');

async function twoRooms(h) {
  const r1 = await h.act('A', 'room.create', { settleMode: 'score' });
  await h.act('B', 'room.join', { code: r1.code });
  const r2 = await h.act('A', 'room.create', { settleMode: 'score' });
  await h.act('B', 'room.join', { code: r2.code });
  return { r1, r2 };
}

test('P0-1 跨房 chargeRespond / chargeCancel 被拒绝且净分不变', async () => {
  const h = createHarness();
  const { r1, r2 } = await twoRooms(h);
  const charge = await h.act('B', 'record.chargeCreate', { roomId: r2.roomId, fromOpenid: 'A', amount: 30 });

  await assert.rejects(
    () => h.act('A', 'record.chargeRespond', { roomId: r1.roomId, recordId: charge.recordId, accept: true }),
    (e) => e.code === 'ERR_INVALID_PARAM'
  );
  assert.strictEqual((await h.records(r1.roomId)).length, 0);
  assert.deepStrictEqual(await h.netScores(r1.roomId), { A: 0, B: 0 });

  const rec = (await h.records(r2.roomId)).find((r) => r._id === charge.recordId);
  assert.strictEqual(rec.status, 'pending_confirm');
  assert.strictEqual((await h.room(r2.roomId)).pending.charge.count, 1);
  assert.deepStrictEqual(await h.netScores(r2.roomId), { A: 0, B: 0 });

  await assert.rejects(
    () => h.act('B', 'record.chargeCancel', { roomId: r1.roomId, recordId: charge.recordId }),
    (e) => e.code === 'ERR_INVALID_PARAM'
  );
  assert.strictEqual((await h.records(r2.roomId)).find((r) => r._id === charge.recordId).status, 'pending_confirm');
});

test('P0-2 非成员不能 noWin / 撤回本人输入 / batch.reinput', async () => {
  const h = createHarness();
  const room = await h.act('A', 'room.create', { settleMode: 'score' });
  await h.act('B', 'room.join', { code: room.code });
  const a = await h.act('A', 'record.unspecifiedSubmit', { roomId: room.roomId, direction: 'credit', amount: 50 });

  await assert.rejects(
    () => h.act('Z', 'record.noWin', { roomId: room.roomId, batchId: a.batchId }),
    (e) => e.code === 'ERR_NOT_MEMBER'
  );
  await assert.rejects(
    () => h.act('Z', 'record.unspecifiedWithdraw', { roomId: room.roomId, batchId: a.batchId }),
    (e) => e.code === 'ERR_NOT_MEMBER'
  );
  await assert.rejects(
    () => h.act('Z', 'batch.reinput', { roomId: room.roomId, batchId: a.batchId }),
    (e) => e.code === 'ERR_NOT_MEMBER'
  );
  const batch = (await h.batches(room.roomId))[0];
  assert.deepStrictEqual(batch.noWinOpenids, []);
});

test('P0-3 跨房 revoke.respond 不清空本房待办', async () => {
  const h = createHarness();
  const { r1, r2 } = await twoRooms(h);
  const rec = await h.act('A', 'record.pay', { roomId: r1.roomId, toOpenid: 'B', amount: 10 });
  const revoke = await h.act('A', 'revoke.request', {
    roomId: r1.roomId,
    targetType: 'record',
    targetId: rec.recordId
  });
  await assert.rejects(
    () => h.act('B', 'revoke.respond', { roomId: r2.roomId, revokeId: revoke.revokeId, accept: true }),
    (e) => e.code === 'ERR_INVALID_PARAM'
  );
  assert.ok((await h.room(r1.roomId)).pending.revoke);
  assert.strictEqual((await h.room(r2.roomId)).pending.revoke, null);
  const req = (await h.db.collection('revoke_requests').doc(revoke.revokeId).get()).data;
  assert.strictEqual(req.status, 'pending');
});

test('P0-3 跨房 settle.respond 不改本房状态', async () => {
  const h = createHarness();
  const { r1, r2 } = await twoRooms(h);
  const s1 = await h.act('A', 'settle.request', { roomId: r1.roomId });
  const s2 = await h.act('A', 'settle.request', { roomId: r2.roomId });
  await assert.rejects(
    () => h.act('B', 'settle.respond', { roomId: r2.roomId, settlementId: s1.settlementId, accept: true }),
    (e) => e.code === 'ERR_INVALID_PARAM'
  );
  assert.strictEqual((await h.room(r2.roomId)).status, 'settling');
  assert.ok((await h.room(r2.roomId)).pending.settlement);
  const st2 = (await h.db.collection('settlements').doc(s2.settlementId).get()).data;
  assert.strictEqual(st2.status, 'pending');
});

test('P0-7 已结算房间不能再把离场成员恢复为 active', async () => {
  const h = createHarness();
  const room = await h.act('A', 'room.create', { settleMode: 'score' });
  await h.act('B', 'room.join', { code: room.code });
  await h.act('A', 'record.pay', { roomId: room.roomId, toOpenid: 'B', amount: 10 });
  const st = await h.act('A', 'settle.request', { roomId: room.roomId });
  await h.act('B', 'settle.respond', { roomId: room.roomId, settlementId: st.settlementId, accept: true });
  await h.act('B', 'room.exit', { roomId: room.roomId });

  await assert.rejects(() => h.act('B', 'room.join', { code: room.code }), (e) => e.code === 'ERR_ROOM_NOT_JOINABLE');
  const member = (await h.members(room.roomId)).find((m) => m.openid === 'B');
  assert.strictEqual(member.state, 'left');
});

test('P0-4 已拒绝结算不会被 completeSettlement 定稿', async () => {
  const h = createHarness();
  const room = await h.act('A', 'room.create', { settleMode: 'score' });
  await h.act('B', 'room.join', { code: room.code });
  const st = await h.act('A', 'settle.request', { roomId: room.roomId });
  await h.act('B', 'settle.respond', { roomId: room.roomId, settlementId: st.settlementId, accept: false });

  await assert.rejects(
    () => completeSettlement(h.db, room.roomId, st.settlementId),
    (e) => e.code === 'ERR_STATE_DRIFT'
  );
  assert.strictEqual((await h.room(room.roomId)).status, 'playing');
  const settlement = (await h.db.collection('settlements').doc(st.settlementId).get()).data;
  assert.strictEqual(settlement.status, 'rejected');
});

test('P0-6 结算前校验 Σ净分，漂移时拒绝定稿并保持 settling', async () => {
  const h = createHarness();
  const room = await h.act('A', 'room.create', { settleMode: 'score' });
  await h.act('B', 'room.join', { code: room.code });
  await h.act('A', 'record.pay', { roomId: room.roomId, toOpenid: 'B', amount: 10 });
  await h.db.collection('room_members').doc(`${room.roomId}_A`).update({ data: { netScore: -9 } });

  const st = await h.act('A', 'settle.request', { roomId: room.roomId });
  await assert.rejects(
    () => h.act('B', 'settle.respond', { roomId: room.roomId, settlementId: st.settlementId, accept: true }),
    (e) => e.code === 'ERR_INVARIANT_BROKEN'
  );
  assert.strictEqual((await h.room(room.roomId)).status, 'settling');
  const settlement = (await h.db.collection('settlements').doc(st.settlementId).get()).data;
  assert.strictEqual(settlement.status, 'snapshotting');
});

test('P1-9/10/11 room.get 下发 pendingCharge、activeBatchId 与批次 diff', async () => {
  const h = createHarness();
  const room = await h.act('A', 'room.create', { settleMode: 'score' });
  await h.act('B', 'room.join', { code: room.code });
  const charge = await h.act('B', 'record.chargeCreate', { roomId: room.roomId, fromOpenid: 'A', amount: 5 });
  let view = await h.act('A', 'room.get', { roomId: room.roomId });
  assert.ok(view.pendingCharge);
  assert.strictEqual(view.pendingCharge._id, charge.recordId);

  const batch = await h.act('A', 'record.unspecifiedSubmit', { roomId: room.roomId, direction: 'credit', amount: 10 });
  view = await h.act('A', 'room.get', { roomId: room.roomId });
  assert.strictEqual(view.room.activeBatchId, batch.batchId);
  const b = view.batches.find((x) => x.batchId === batch.batchId);
  assert.strictEqual(b.diff, 10);
  // R2：组头人称/时间需要批次发起者与收尾时间（收集期 closedAt=null，不得是 undefined）
  assert.strictEqual(b.initiatorOpenid, 'A');
  assert.strictEqual(b.closedAt, null);
});

test('P1-16 未配置 SHARE_SECRET 时不签发/不通过分享 token', () => {
  const old = process.env.SHARE_SECRET;
  delete process.env.SHARE_SECRET;
  try {
    assert.strictEqual(signShareToken('sid', false), null);
    assert.strictEqual(verifyShareToken('abc.def'), null);
  } finally {
    process.env.SHARE_SECRET = old;
  }
});

test('P0-4 批次收尾不摘掉阶段 2 期间新建的批次', async () => {
  const h = createHarness();
  const room = await h.threePlayerRoom();
  await h.act('A', 'record.unspecifiedSubmit', { roomId: room.roomId, direction: 'credit', amount: 40 });
  const b = await h.act('B', 'record.unspecifiedSubmit', { roomId: room.roomId, direction: 'debit', amount: 40 });
  const batch = (await h.batches(room.roomId))[0];
  assert.strictEqual(batch.status, 'collecting'); // C 在线未响应，未自动对账

  // 模拟阶段 1 完成 + 同时新开一个批次
  await h.db.collection('batches').doc(batch._id).update({
    data: {
      status: 'reconciling',
      applyCursor: {
        dir: 'balanced',
        recordIds: batch.entries.map((e) => e.recordId),
        memberOpenids: ['A', 'B'],
        recIdx: 0,
        memIdx: 0
      },
      diff: 0,
      appliedAt: null
    }
  });
  const newBatchId = 'bat_new';
  await h.db.collection('batches').doc(newBatchId).set({
    data: { roomId: room.roomId, status: 'collecting', entries: [], noWinOpenids: [] }
  });
  const roomDoc = await h.room(room.roomId);
  await h.db.collection('rooms').doc(room.roomId).update({
    data: { activeBatchId: newBatchId, pending: Object.assign({}, roomDoc.pending, { batch: { batchId: newBatchId, status: 'collecting' } }) }
  });

  await applyBatchResult(h.db, batch._id);
  const after = await h.room(room.roomId);
  assert.strictEqual(after.activeBatchId, newBatchId, '新批次必须保留');
  assert.strictEqual(after.pending.batch.batchId, newBatchId);
  assert.strictEqual((await h.batches(room.roomId)).find((x) => x._id === batch._id).status, 'balanced');
  assert.strictEqual(await h.sum(room.roomId), 0);
});

test('P1-13 大房间 record.list 的 total 不再截断在 600', async () => {
  const h = createHarness();
  const room = await h.act('A', 'room.create', { settleMode: 'score' });
  await h.act('B', 'room.join', { code: room.code });
  for (let i = 1; i <= 650; i++) {
    await h.db.collection('records').add({
      data: {
        _id: `bulk_${i}`,
        roomId: room.roomId,
        seq: i,
        type: 'pay',
        status: 'effective',
        amount: 1,
        fromOpenid: 'A',
        toOpenid: 'B',
        creatorOpenid: 'A',
        direction: null,
        batchId: null,
        createdAt: h.now(),
        effectiveAt: h.now()
      }
    });
  }
  const out = await h.act('A', 'record.list', { roomId: room.roomId, onlyMine: true, limit: 50 });
  assert.strictEqual(out.total, 650);
  assert.strictEqual(out.list.length, 50);
});

test('P1-13 写操作后的权限计算使用 200 条窗口（recordLimit=1 也能撤回）', async () => {
  const h = createHarness();
  const room = await h.act('A', 'room.create', { settleMode: 'score' });
  await h.act('B', 'room.join', { code: room.code });
  await h.act('A', 'record.pay', { roomId: room.roomId, toOpenid: 'B', amount: 10 });
  const view = await buildRoomView(h.db, await h.room(room.roomId), 'A', { recordLimit: 1 });
  assert.strictEqual(view.permissions.canRevoke, true);
  assert.strictEqual(view.records.length, 1);
});