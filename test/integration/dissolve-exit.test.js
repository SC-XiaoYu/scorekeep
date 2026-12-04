'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { createHarness } = require('../helpers/harness');

test('解散投票：全票通过 → 房间关闭、实时数据清空、无历史', async () => {
  const h = createHarness();
  const room = await h.threePlayerRoom();
  await h.act('A', 'record.pay', { roomId: room.roomId, toOpenid: 'B', amount: 10 });

  const req = await h.act('A', 'room.dissolveRequest', { roomId: room.roomId });
  assert.strictEqual(req.kind, 'owner_unsettled');
  assert.deepStrictEqual([...req.voters].sort(), ['A', 'B', 'C']);
  assert.strictEqual(req.autoPassed, false);
  assert.strictEqual((await h.room(room.roomId)).status, 'dissolving');

  // 解散投票中禁止离场
  await assert.rejects(() => h.act('B', 'room.exit', { roomId: room.roomId }), (e) => e.code === 'ERR_ROOM_LOCKED');

  await h.act('B', 'room.dissolveRespond', { roomId: room.roomId, dissolveId: req.dissolveId, accept: true });
  const out = await h.act('C', 'room.dissolveRespond', {
    roomId: room.roomId,
    dissolveId: req.dissolveId,
    accept: true
  });
  assert.strictEqual(out.dissolved, true);

  const roomAfter = await h.room(room.roomId);
  assert.strictEqual(roomAfter.isDeleted, true);
  assert.strictEqual(roomAfter.disbandReason, 'owner_unsettled');
  assert.strictEqual((await h.db.collection('records').where({ roomId: room.roomId }).get()).data.length, 0);
  assert.strictEqual((await h.members(room.roomId)).length, 0);
  await assert.rejects(() => h.act('A', 'room.get', { roomId: room.roomId }), (e) => e.code === 'ERR_ROOM_DISBANDED');
});

test('解散失败：非全票 → 房间恢复 + 30 分钟冷却', async () => {
  const h = createHarness();
  const room = await h.threePlayerRoom();
  const req = await h.act('A', 'room.dissolveRequest', { roomId: room.roomId });
  const out = await h.act('B', 'room.dissolveRespond', {
    roomId: room.roomId,
    dissolveId: req.dissolveId,
    accept: false
  });
  assert.strictEqual(out.status, 'failed');
  const roomAfter = await h.room(room.roomId);
  assert.strictEqual(roomAfter.status, 'playing');
  assert.ok(roomAfter.ownerDissolveCooldownUntil > h.now());

  await assert.rejects(
    () => h.act('A', 'room.dissolveRequest', { roomId: room.roomId }),
    (e) => e.code === 'ERR_DISSOLVE_COOLDOWN'
  );

  // 冷却结束后可再次发起
  h.advance(30 * 60000 + 1000);
  const again = await h.act('A', 'room.dissolveRequest', { roomId: room.roomId });
  assert.ok(again.dissolveId);
});

test('解散校验：非房主 / 有待确认收取 / 有收集中对账', async () => {
  const h = createHarness();
  const room = await h.threePlayerRoom();
  await assert.rejects(
    () => h.act('B', 'room.dissolveRequest', { roomId: room.roomId }),
    (e) => e.code === 'ERR_DISSOLVE_NOT_OWNER'
  );
  const charge = await h.act('B', 'record.chargeCreate', { roomId: room.roomId, fromOpenid: 'C', amount: 5 });
  await assert.rejects(
    () => h.act('A', 'room.dissolveRequest', { roomId: room.roomId }),
    (e) => e.code === 'ERR_PENDING_CHARGE'
  );
  await h.act('B', 'record.chargeCancel', { roomId: room.roomId, recordId: charge.recordId });
  await h.act('A', 'record.unspecifiedSubmit', { roomId: room.roomId, direction: 'credit', amount: 10 });
  await assert.rejects(
    () => h.act('A', 'room.dissolveRequest', { roomId: room.roomId }),
    (e) => e.code === 'ERR_PENDING_BATCH'
  );
});

test('仅房主在线：一人即全票并解散', async () => {
  const h = createHarness();
  const room = await h.threePlayerRoom();
  await h.act('B', 'room.leave', { roomId: room.roomId });
  await h.act('C', 'room.leave', { roomId: room.roomId });
  const req = await h.act('A', 'room.dissolveRequest', { roomId: room.roomId });
  assert.strictEqual(req.autoPassed, true);
  const roomAfter = await h.room(room.roomId);
  assert.strictEqual(roomAfter.isDeleted, true);
});

test('已结算房间：房主二次确认直接解散，历史快照保留', async () => {
  const h = createHarness();
  const room = await h.act('A', 'room.create', { settleMode: 'money', unitPriceCents: 100 });
  await h.act('B', 'room.join', { code: room.code });
  await h.act('A', 'record.pay', { roomId: room.roomId, toOpenid: 'B', amount: 10 });
  const req = await h.act('A', 'settle.request', { roomId: room.roomId });
  await h.act('B', 'settle.respond', { roomId: room.roomId, settlementId: req.settlementId, accept: true });

  const out = await h.act('A', 'room.dissolveRequest', { roomId: room.roomId });
  assert.strictEqual(out.kind, 'owner_settled');
  assert.strictEqual((await h.room(room.roomId)).disbandReason, 'owner_settled');
  // 历史快照仍在 7 天内可读
  const detail = await h.act('A', 'history.detail', { roomId: room.roomId });
  assert.strictEqual(detail.available, true);
  assert.strictEqual(detail.snapshot.participants.length, 2);
});

test('离场：取消本人待确认收取；结算中离场视为拒绝', async () => {
  const h = createHarness();
  const room = await h.act('A', 'room.create', { settleMode: 'score' });
  await h.act('B', 'room.join', { code: room.code });
  await h.act('C', 'room.join', { code: room.code });

  const charge = await h.act('B', 'record.chargeCreate', { roomId: room.roomId, fromOpenid: 'A', amount: 20 });
  await h.act('B', 'room.exit', { roomId: room.roomId });
  const rec = (await h.records(room.roomId)).find((r) => r._id === charge.recordId);
  assert.strictEqual(rec.status, 'cancelled');
  assert.strictEqual(rec.cancelReason, 'left_room');
  const roomDoc = await h.room(room.roomId);
  assert.strictEqual(roomDoc.pending.charge.count, 0);
  const b = (await h.members(room.roomId)).find((m) => m.openid === 'B');
  assert.strictEqual(b.state, 'left');

  // B 可再次加入恢复 active
  await h.act('B', 'room.join', { code: room.code });
  const b2 = (await h.members(room.roomId)).find((m) => m.openid === 'B');
  assert.strictEqual(b2.state, 'active');

  // 结算中离场 = 拒绝
  const st = await h.act('A', 'settle.request', { roomId: room.roomId });
  await h.act('B', 'room.exit', { roomId: room.roomId });
  const settlementDoc = (await h.db.collection('settlements').doc(st.settlementId).get()).data;
  assert.strictEqual(settlementDoc.status, 'rejected');
  const roomAfter = await h.room(room.roomId);
  assert.strictEqual(roomAfter.status, 'playing');
  assert.strictEqual(roomAfter.pending.settlement, null);
});

test('离场：撤销本人批次输入，批次保留他人输入', async () => {
  const h = createHarness();
  const room = await h.act('A', 'room.create', { settleMode: 'score' });
  await h.act('B', 'room.join', { code: room.code });
  await h.act('C', 'room.join', { code: room.code });
  const a = await h.act('A', 'record.unspecifiedSubmit', { roomId: room.roomId, direction: 'credit', amount: 50 });
  const b = await h.act('B', 'record.unspecifiedSubmit', { roomId: room.roomId, direction: 'debit', amount: 50 });
  assert.strictEqual(a.batchId, b.batchId);

  await h.act('B', 'room.exit', { roomId: room.roomId });
  const batch = (await h.batches(room.roomId))[0];
  assert.strictEqual(batch.status, 'collecting');
  assert.strictEqual(batch.entries.length, 1);
  assert.strictEqual(batch.entries[0].openid, 'A');
  const bRec = (await h.records(room.roomId)).find((r) => r._id === b.recordId);
  assert.strictEqual(bRec.status, 'cancelled');
  assert.strictEqual(bRec.cancelReason, 'left_room');
});

test('仅房主一人：canDissolve 可见，发起后直接 autoPassed、不进入投票/冷却', async () => {
  const h = createHarness();
  const room = await h.act('A', 'room.create', { settleMode: 'score' });
  const view = await h.act('A', 'room.get', { roomId: room.roomId });
  assert.strictEqual(view.permissions.canDissolve, true);

  const out = await h.act('A', 'room.dissolveRequest', { roomId: room.roomId });
  assert.strictEqual(out.autoPassed, true);
  const roomDoc = await h.room(room.roomId);
  assert.strictEqual(roomDoc.isDeleted, true);
  assert.strictEqual(roomDoc.disbandReason, 'owner_unsettled');
  assert.strictEqual(roomDoc.ownerDissolveCooldownUntil, null);
});
test('最后一名玩家退出时自动解散房间（单人房不再留空）', async () => {
  const h = createHarness();
  const room = await h.act('A', 'room.create', { settleMode: 'score' });
  const out = await h.act('A', 'room.exit', { roomId: room.roomId });
  assert.strictEqual(out.dissolved, true);
  const roomDoc = await h.room(room.roomId);
  assert.strictEqual(roomDoc.isDeleted, true);
  assert.strictEqual(roomDoc.disbandReason, 'all_left');
});

test('非房主最后离开也会解散房间', async () => {
  const h = createHarness();
  const room = await h.act('A', 'room.create', { settleMode: 'score' });
  await h.act('B', 'room.join', { code: room.code });
  const first = await h.act('A', 'room.exit', { roomId: room.roomId });
  assert.strictEqual(first.dissolved, false);
  assert.strictEqual((await h.room(room.roomId)).status, 'playing');
  const last = await h.act('B', 'room.exit', { roomId: room.roomId });
  assert.strictEqual(last.dissolved, true);
  assert.strictEqual((await h.room(room.roomId)).disbandReason, 'all_left');
});
test('已结算房最后一人退出不删除房间', async () => {
  const h = createHarness();
  const room = await h.act('A', 'room.create', { settleMode: 'score' });
  await h.act('B', 'room.join', { code: room.code });
  await h.act('A', 'record.pay', { roomId: room.roomId, toOpenid: 'B', amount: 10 });
  const st = await h.act('A', 'settle.request', { roomId: room.roomId });
  await h.act('B', 'settle.respond', { roomId: room.roomId, settlementId: st.settlementId, accept: true });

  const first = await h.act('A', 'room.exit', { roomId: room.roomId });
  assert.strictEqual(first.dissolved, false);
  const last = await h.act('B', 'room.exit', { roomId: room.roomId });
  assert.strictEqual(last.dissolved, false);
  const roomDoc = await h.room(room.roomId);
  assert.strictEqual(roomDoc.status, 'settled');
  assert.strictEqual(roomDoc.isDeleted, false);
  assert.strictEqual((await h.act('A', 'history.detail', { roomId: room.roomId })).available, true);
});

test('结算中最后一人退出：先拒绝结算，再 all_left', async () => {
  const h = createHarness();
  const room = await h.act('A', 'room.create', { settleMode: 'score' });
  await h.act('B', 'room.join', { code: room.code });
  const st = await h.act('A', 'settle.request', { roomId: room.roomId });
  const first = await h.act('A', 'room.exit', { roomId: room.roomId });
  assert.strictEqual(first.dissolved, false);
  let roomDoc = await h.room(room.roomId);
  assert.strictEqual(roomDoc.status, 'playing');
  const settlement = (await h.db.collection('settlements').doc(st.settlementId).get()).data;
  assert.strictEqual(settlement.status, 'rejected');

  const last = await h.act('B', 'room.exit', { roomId: room.roomId });
  assert.strictEqual(last.dissolved, true);
  roomDoc = await h.room(room.roomId);
  assert.strictEqual(roomDoc.isDeleted, true);
  assert.strictEqual(roomDoc.disbandReason, 'all_left');
});
test('旧版本卡在 dissolving 的单人房可补做解散', async () => {
  const h = createHarness();
  const room = await h.act('A', 'room.create', { settleMode: 'score' });
  const disId = 'dis_old_stuck';
  await h.db.collection('dissolves').doc(disId).set({
    data: {
      roomId: room.roomId,
      initiatorOpenid: 'A',
      kind: 'owner_unsettled',
      voters: ['A'],
      approvedOpenids: ['A'],
      status: 'pending',
      createdAt: h.now(),
      deadlineAt: h.now() + 300000,
      resolvedAt: null,
      failCooldownUntil: null
    }
  });
  await h.db.collection('rooms').doc(room.roomId).update({
    data: {
      status: 'dissolving',
      activeDissolveId: disId,
      pending: {
        batch: null,
        charge: { count: 0, recordIds: [] },
        revoke: null,
        settlement: null,
        dissolve: { dissolveId: disId, initiatorOpenid: 'A', voters: ['A'], approvedOpenids: ['A'], deadlineAt: h.now() + 300000, kind: 'owner_unsettled' },
        renew: null
      }
    }
  });
  const out = await h.act('A', 'room.dissolveRequest', { roomId: room.roomId });
  assert.strictEqual(out.autoPassed, true);
  const roomDoc = await h.room(room.roomId);
  assert.strictEqual(roomDoc.isDeleted, true);
  assert.strictEqual(roomDoc.disbandReason, 'owner_unsettled');
});