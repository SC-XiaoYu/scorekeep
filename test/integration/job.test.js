'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { createHarness } = require('../helpers/harness');

const batchTask = require('../../cloudfunctions/job-timer/tasks/batch');
const revokeTask = require('../../cloudfunctions/job-timer/tasks/revoke');
const lifecycleTask = require('../../cloudfunctions/job-timer/tasks/lifecycle');
const settleTask = require('../../cloudfunctions/job-timer/tasks/settle');
const lifecycleLib = require('../../cloudfunctions/job-timer/lib/lifecycle');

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

test('J-7 24 小时到期无人在线 → 不再立即解散，硬到期（+1h）后 J-10 强解', async () => {
  const h = createHarness();
  const room = await h.act('A', 'room.create', { settleMode: 'score' });
  await h.act('B', 'room.join', { code: room.code });
  await h.act('A', 'room.leave', { roomId: room.roomId });
  await h.act('B', 'room.leave', { roomId: room.roomId });
  h.advance(24 * 3600000 + 1000);
  const out = await lifecycleTask.run(ctxOf(h));
  assert.strictEqual(out.J7, 1);
  let roomDoc = await h.room(room.roomId);
  assert.strictEqual(roomDoc.isDeleted, false, '新规则：到期无在线不再立即解散');
  assert.strictEqual(roomDoc.status, 'playing');
  assert.strictEqual(roomDoc.renewState, 'none');

  h.setNow(roomDoc.hardExpiresAt + 1000);
  const out2 = await lifecycleTask.run(ctxOf(h));
  assert.strictEqual(out2.J10, 1);
  roomDoc = await h.room(room.roomId);
  assert.strictEqual(roomDoc.isDeleted, true);
  assert.strictEqual(roomDoc.disbandReason, 'force_expired');
});

test('J-8 / J-9 / J-10：24 小时发起续期 → 全票通过 → 续期时刻 +24h（可再次续期）', async () => {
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

  const accepted = await h.act('A', 'room.renewRespond', { roomId: room.roomId, accept: true });
  assert.strictEqual(accepted.status, 'pending');
  const passedAt = h.now();
  const passed = await h.act('B', 'room.renewRespond', { roomId: room.roomId, accept: true });
  assert.strictEqual(passed.status, 'passed');
  roomDoc = await h.room(room.roomId);
  // 新规则：通过后 renewState 复位 'none'（下一轮可再次续期）、expiresAt = 通过时刻 + 24h
  assert.strictEqual(roomDoc.renewState, 'none');
  assert.strictEqual(roomDoc.renewPassedAt, passedAt);
  assert.strictEqual(roomDoc.expiresAt, passedAt + 24 * 3600000);
  assert.strictEqual(roomDoc.hardExpiresAt, roomDoc.expiresAt + 3600000);
  assert.strictEqual(roomDoc.pending.renew, null);
  assert.strictEqual(roomDoc.status, 'playing');
});

test('J-9 续期超时视为不续期 → hardExpiresAt（到期 +1h）强制解散', async () => {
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
  assert.strictEqual(roomDoc.hardExpiresAt, roomDoc.expiresAt + 3600000);
  h.setNow(roomDoc.hardExpiresAt + 1000);
  const out10 = await lifecycleTask.run(ctxOf(h));
  assert.strictEqual(out10.J10, 1);
  roomDoc = await h.room(room.roomId);
  assert.strictEqual(roomDoc.disbandReason, 'force_expired');
  assert.strictEqual(roomDoc.isDeleted, true);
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
  assert.ok(
    (await h.db.collection('history_chunks').where({ settlementId: st.settlementId }).get()).data.length >= 1,
    '结算后应写 history_chunks 分块'
  );

  h.advance(8 * 86400000);
  const out = await settleTask.run(ctxOf(h));
  assert.ok(out.J11 >= 1);
  assert.ok(out.J11c >= 1);
  assert.strictEqual((await h.db.collection('history_snapshots').where({ roomId: room.roomId }).get()).data.length, 0);
  assert.strictEqual(
    (await h.db.collection('history_chunks').where({ settlementId: st.settlementId }).get()).data.length,
    0,
    'J-11 必须同时清掉历史分块'
  );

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
test('J-18 / closeRoom requireEmpty：activeCount=0 但仍有 active 成员 → 预检命中 skipped 且零写入', async () => {
  const h = createHarness();
  const room = await h.act('A', 'room.create', { settleMode: 'score' });
  await h.act('B', 'room.join', { code: room.code });
  // 模拟 J-18 扫描与关闭之间的并发窗口残留：activeCount 已被扣到 0，但成员仍 active
  await h.db.collection('rooms').doc(room.roomId).update({ data: { activeCount: 0 } });
  const before = await h.room(room.roomId);

  // 真实生产语义：事务外预检（普通集合查询）命中 active 成员即跳过，不再依赖事务内 where
  const errors = [];
  const origError = console.error;
  console.error = (...args) => errors.push(args);
  let res;
  try {
    res = await lifecycleLib.closeRoom(h.db, before, 'all_left', h.now(), { requireEmpty: true });
  } finally {
    console.error = origError;
  }
  assert.deepStrictEqual(res, { skipped: 'not_empty' });
  assert.strictEqual(errors.filter((a) => String(a[0]).includes('[closeRoom]')).length, 0, '预检命中不得打 error 日志');

  const after = await h.room(room.roomId);
  assert.strictEqual(after.status, 'playing');
  assert.strictEqual(after.isDeleted, false);
  assert.strictEqual(after.rev, before.rev, '跳过时事务必须零写入（不得写 rooms）');
  const code = (await h.db.collection('room_codes').doc(room.code).get()).data;
  assert.strictEqual(code.state, 'occupied', '跳过时不得释放房号');
  assert.ok((await h.members(room.roomId)).length >= 2, '跳过时不得清理实时子数据');

  // J-18 走 requireEmpty 后同样跳过，且不计入 out.J18
  const out = await lifecycleTask.run(ctxOf(h));
  assert.strictEqual(out.J18, 0);
  assert.strictEqual((await h.room(room.roomId)).status, 'playing');

  // 房间在竞态中已被他人关闭：预检通过后由事务返回 skipped 而非抛错（保持定时任务健壮）
  await h.db.collection('room_members').doc(`${room.roomId}_A`).update({ data: { state: 'left' } });
  await h.db.collection('room_members').doc(`${room.roomId}_B`).update({ data: { state: 'left' } });
  await h.db.collection('rooms').doc(room.roomId).update({ data: { isDeleted: true, status: 'closed' } });
  const res2 = await lifecycleLib.closeRoom(h.db, before, 'all_left', h.now(), { requireEmpty: true });
  assert.deepStrictEqual(res2, { skipped: 'not_closable' });
});

test('closeRoom requireEmpty：预检查询异常 → precheck_failed 保守跳过且零写入', async () => {
  const h = createHarness();
  const room = await h.act('A', 'room.create', { settleMode: 'score' });
  await h.act('B', 'room.join', { code: room.code });
  const before = await h.room(room.roomId);

  // 注入一次预检查询异常（模拟数据库瞬时不可用）
  const origCollection = h.db.collection;
  let fail = true;
  h.db.collection = function (name) {
    if (name === 'room_members' && fail) {
      fail = false;
      throw new Error('injected db failure');
    }
    return origCollection.call(h.db, name);
  };
  const warns = [];
  const origWarn = console.warn;
  console.warn = (...args) => warns.push(args);
  let res;
  try {
    res = await lifecycleLib.closeRoom(h.db, before, 'all_left', h.now(), { requireEmpty: true });
  } finally {
    console.warn = origWarn;
    h.db.collection = origCollection;
  }
  assert.strictEqual(res.skipped, 'precheck_failed');
  assert.ok(res.error, '返回值应标注预检错误');
  assert.ok(
    warns.some((a) => String(a[0]).includes('[closeRoom]')),
    '预检异常应告警一条'
  );

  // 保守跳过：不关闭、不释放房号、不清理实时子数据（下一轮任务可重试）
  const after = await h.room(room.roomId);
  assert.strictEqual(after.status, 'playing');
  assert.strictEqual(after.isDeleted, false);
  assert.strictEqual(after.rev, before.rev);
  assert.strictEqual((await h.db.collection('room_codes').doc(room.code).get()).data.state, 'occupied');
  assert.ok((await h.members(room.roomId)).length >= 2, '预检异常时不得 purge 实时子数据');
});

test('closeRoom requireEmpty：预检通过但事务内 activeCount>0 → skipped 且零写入（并发窗口）', async () => {
  const h = createHarness();
  const room = await h.act('A', 'room.create', { settleMode: 'score' });
  // 预检视角：成员已全部离场（无 active）；但 activeCount 被并发 join/漂移写成 1
  await h.db.collection('room_members').doc(`${room.roomId}_A`).update({ data: { state: 'left' } });
  await h.db.collection('rooms').doc(room.roomId).update({ data: { activeCount: 1 } });
  const before = await h.room(room.roomId);

  const res = await lifecycleLib.closeRoom(h.db, before, 'all_left', h.now(), { requireEmpty: true });
  assert.deepStrictEqual(res, { skipped: 'not_empty' });

  // 事务内判定非空必须整体回滚：不得写 rooms、不得 releaseCode/purgeRoomData
  const after = await h.room(room.roomId);
  assert.strictEqual(after.status, 'playing');
  assert.strictEqual(after.isDeleted, false);
  assert.strictEqual(after.rev, before.rev, '事务内判定非空必须整体回滚（含 rev+1）');
  assert.strictEqual((await h.db.collection('room_codes').doc(room.code).get()).data.state, 'occupied');
  assert.strictEqual((await h.members(room.roomId)).length, 1, '跳过时不得清理实时子数据');
});

test('J-14 activeCount 漂移：只告警不修复', async () => {
  const h = createHarness();
  const room = await h.act('A', 'room.create', { settleMode: 'score' });
  await h.act('B', 'room.join', { code: room.code });
  // 真实 active 成员 2 人，缓存被写成 1
  await h.db.collection('rooms').doc(room.roomId).update({ data: { activeCount: 1 } });

  const logs = [];
  const origError = console.error;
  console.error = (...args) => {
    logs.push(args);
  };
  let out;
  try {
    out = await settleTask.run(ctxOf(h));
  } finally {
    console.error = origError;
  }

  assert.ok(out.J14 >= 1, '漂移应计入 out.J14');
  const drift = logs.find((a) => a[0] === '[STATE_DRIFT]' && a[1] && a[1].field === 'activeCount');
  assert.ok(drift, '应打印 [STATE_DRIFT] activeCount');
  assert.strictEqual(drift[1].roomId, room.roomId);
  assert.strictEqual(drift[1].activeCount, 1);
  assert.strictEqual(drift[1].actual, 2);
  assert.strictEqual((await h.room(room.roomId)).activeCount, 1, 'J-14 不得修复字段');
});

test('J-14 activeCount 一致时不告警', async () => {
  const h = createHarness();
  const room = await h.act('A', 'room.create', { settleMode: 'score' });
  await h.act('B', 'room.join', { code: room.code });
  assert.strictEqual((await h.room(room.roomId)).activeCount, 2);

  const logs = [];
  const origError = console.error;
  console.error = (...args) => {
    logs.push(args);
  };
  let out;
  try {
    out = await settleTask.run(ctxOf(h));
  } finally {
    console.error = origError;
  }

  assert.strictEqual(out.J14, 0);
  assert.strictEqual(logs.filter((a) => a[0] === '[STATE_DRIFT]' && a[1] && a[1].field === 'activeCount').length, 0);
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