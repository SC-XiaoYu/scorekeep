'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { createHarness } = require('../helpers/harness');

test('建房：6 位房号、结算方式、房主与成员、按钮权限', async () => {
  const h = createHarness();
  const room = await h.act('A', 'room.create', { settleMode: 'money', unitPriceCents: 500 });
  assert.match(room.code, /^\d{6}$/);
  assert.strictEqual(room.settleMode, 'money');
  assert.strictEqual(room.unitPriceCents, 500);

  const joined = await h.act('B', 'room.join', { code: room.code });
  assert.strictEqual(joined.roomId, room.roomId);
  assert.strictEqual(joined.isMember, false);

  const view = await h.act('B', 'room.get', { roomId: room.roomId });
  assert.strictEqual(view.members.length, 2);
  assert.strictEqual(view.members[0].isOwner, true);
  assert.strictEqual(view.members[1].isMe, true);
  assert.strictEqual(view.permissions.canRecord, true);
  assert.deepStrictEqual(view.room.labels, ['进行中']);
  assert.strictEqual(view.room.settleMode, 'money');
});

test('建房校验：未选结算方式 / 单价非法', async () => {
  const h = createHarness();
  await assert.rejects(() => h.act('A', 'room.create', {}), (e) => e.code === 'ERR_SETTLE_MODE_REQUIRED');
  await assert.rejects(
    () => h.act('A', 'room.create', { settleMode: 'money' }),
    (e) => e.code === 'ERR_PRICE_REQUIRED'
  );
  await assert.rejects(
    () => h.act('A', 'room.create', { settleMode: 'money', unitPriceCents: 0 }),
    (e) => e.code === 'ERR_PRICE_REQUIRED'
  );

});

test('加入：房号不足 6 位 / 不存在 / 重复加入幂等', async () => {
  const h = createHarness();
  await assert.rejects(() => h.act('B', 'room.join', { code: '123' }), (e) => e.code === 'ERR_NEED_6_DIGITS');
  await assert.rejects(() => h.act('B', 'room.join', { code: '000000' }), (e) => e.code === 'ERR_ROOM_NOT_FOUND');
  const room = await h.act('A', 'room.create', { settleMode: 'score' });
  await h.act('B', 'room.join', { code: room.code });
  const again = await h.act('B', 'room.join', { code: room.code });
  assert.strictEqual(again.isMember, true);
  const members = await h.members(room.roomId);
  assert.strictEqual(members.length, 2);
});

test('指定支付：提交即生效，付款方 -X、收款方 +X，净分守恒', async () => {
  const h = createHarness();
  const room = await h.act('A', 'room.create', { settleMode: 'score' });
  await h.act('B', 'room.join', { code: room.code });
  h.advance(60000);

  const out = await h.act('A', 'record.pay', { roomId: room.roomId, toOpenid: 'B', amount: 30 });
  assert.ok(out.recordId);
  const scores = await h.netScores(room.roomId);
  assert.strictEqual(scores.A, -30);
  assert.strictEqual(scores.B, 30);
  assert.strictEqual(await h.sum(room.roomId), 0);

  const records = await h.records(room.roomId);
  assert.strictEqual(records[0].type, 'pay');
  assert.strictEqual(records[0].status, 'effective');
  assert.strictEqual(records[0].fromOpenid, 'A');
  assert.strictEqual(records[0].toOpenid, 'B');
});

test('指定支付校验：金额 0 / 超限 / 自己付自己 / 对方离场', async () => {
  const h = createHarness();
  const room = await h.act('A', 'room.create', { settleMode: 'score' });
  await h.act('B', 'room.join', { code: room.code });
  await assert.rejects(
    () => h.act('A', 'record.pay', { roomId: room.roomId, toOpenid: 'B', amount: 0 }),
    (e) => e.code === 'ERR_AMOUNT_REQUIRED'
  );
  await assert.rejects(
    () => h.act('A', 'record.pay', { roomId: room.roomId, toOpenid: 'B', amount: 1000000 }),
    (e) => e.code === 'ERR_AMOUNT_RANGE'
  );
  await assert.rejects(
    () => h.act('A', 'record.pay', { roomId: room.roomId, toOpenid: 'A', amount: 10 }),
    (e) => e.code === 'ERR_TARGET_REQUIRED'
  );
  await h.act('B', 'room.exit', { roomId: room.roomId });
  await assert.rejects(
    () => h.act('A', 'record.pay', { roomId: room.roomId, toOpenid: 'B', amount: 10 }),
    (e) => e.code === 'ERR_TARGET_LEFT'
  );
});

test('指定收取：发起待确认 → 付款方确认生效；拒绝/取消不变净分', async () => {
  const h = createHarness();
  const room = await h.act('A', 'room.create', { settleMode: 'score' });
  await h.act('B', 'room.join', { code: room.code });

  // B（收款方）向 A（付款方）收取 20
  const created = await h.act('B', 'record.chargeCreate', { roomId: room.roomId, fromOpenid: 'A', amount: 20 });
  let scores = await h.netScores(room.roomId);
  assert.strictEqual(scores.A, 0);
  assert.strictEqual(scores.B, 0);
  let records = await h.records(room.roomId);
  assert.strictEqual(records[0].status, 'pending_confirm');

  const ok = await h.act('A', 'record.chargeRespond', { roomId: room.roomId, recordId: created.recordId, accept: true });
  assert.strictEqual(ok.status, 'effective');
  scores = await h.netScores(room.roomId);
  assert.strictEqual(scores.A, -20);
  assert.strictEqual(scores.B, 20);
  assert.strictEqual((await h.room(room.roomId)).pending.charge.count, 0);

  // 拒绝分支
  const created2 = await h.act('B', 'record.chargeCreate', { roomId: room.roomId, fromOpenid: 'A', amount: 5 });
  const rejected = await h.act('A', 'record.chargeRespond', { roomId: room.roomId, recordId: created2.recordId, accept: false });
  assert.strictEqual(rejected.status, 'rejected');
  scores = await h.netScores(room.roomId);
  assert.strictEqual(scores.A, -20);
  assert.strictEqual(scores.B, 20);

  // 发起人取消分支
  const created3 = await h.act('B', 'record.chargeCreate', { roomId: room.roomId, fromOpenid: 'A', amount: 7 });
  await h.act('B', 'record.chargeCancel', { roomId: room.roomId, recordId: created3.recordId });
  records = await h.records(room.roomId);
  const cancelled = records.find((r) => r._id === created3.recordId);
  assert.strictEqual(cancelled.status, 'cancelled');
  assert.strictEqual((await h.room(room.roomId)).pending.charge.count, 0);
});

test('资金不变量：任何操作后 Σ净分 = 0', async () => {
  const h = createHarness();
  const room = await h.act('A', 'room.create', { settleMode: 'score' });
  await h.act('B', 'room.join', { code: room.code });
  await h.act('C', 'room.join', { code: room.code });
  await h.act('A', 'record.pay', { roomId: room.roomId, toOpenid: 'B', amount: 50 });
  await h.act('C', 'record.pay', { roomId: room.roomId, toOpenid: 'A', amount: 20 });
  const c = await h.act('B', 'record.chargeCreate', { roomId: room.roomId, fromOpenid: 'C', amount: 30 });
  await h.act('C', 'record.chargeRespond', { roomId: room.roomId, recordId: c.recordId, accept: true });
  assert.strictEqual(await h.sum(room.roomId), 0);
  const scores = await h.netScores(room.roomId);
  // A: -50 +20 = -30；B: +50 +30 = +80；C: -20 -30 = -50
  assert.strictEqual(scores.A, -30);
  assert.strictEqual(scores.B, 80);
  assert.strictEqual(scores.C, -50);
});

test('record.list：只看自己（含本人参与批次整批可见）', async () => {
  const h = createHarness();
  const room = await h.act('A', 'room.create', { settleMode: 'score' });
  await h.act('B', 'room.join', { code: room.code });
  await h.act('C', 'room.join', { code: room.code });
  await h.act('A', 'record.pay', { roomId: room.roomId, toOpenid: 'B', amount: 10 });
  await h.act('B', 'record.pay', { roomId: room.roomId, toOpenid: 'C', amount: 5 });

  const all = await h.act('C', 'record.list', { roomId: room.roomId });
  assert.strictEqual(all.list.length, 2);
  const mine = await h.act('C', 'record.list', { roomId: room.roomId, onlyMine: true });
  assert.strictEqual(mine.list.length, 1);
  assert.strictEqual(mine.list[0].toOpenid, 'C');

  const none = await h.act('C', 'record.list', { roomId: room.roomId, onlyMine: true, beforeSeq: 1 });
  assert.strictEqual(none.list.length, 0);
});

test('room.qrcode：无 openapi 权限时回退，不抛错并校验成员', async () => {
  const h = createHarness();
  const room = await h.act('A', 'room.create', { settleMode: 'score' });
  const out = await h.act('A', 'room.qrcode', { roomId: room.roomId });
  assert.strictEqual(out.available, false);
  await assert.rejects(() => h.act('B', 'room.qrcode', { roomId: room.roomId }), (e) => e.code === 'ERR_NOT_MEMBER');
});