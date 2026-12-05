/* J-14 扩展：续期字段兜底巡检（T55）
 * 覆盖：缺 hardExpiresAt 的历史房间回填、回填幂等、回填后 J-10 正常收起、
 *       卡住 playing 与 renewState='passed' 残留告警、合法房间不误报、不受抽样门限影响。
 */
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { createHarness } = require('../helpers/harness');

const settleTask = require('../../cloudfunctions/job-timer/tasks/settle');
const lifecycleTask = require('../../cloudfunctions/job-timer/tasks/lifecycle');

const H = 3600000;

function ctxOf(h) {
  return { db: h.db, now: h.now };
}

/** 直接改写 rooms 文档（模拟历史/存量数据）；omit 里的字段会被真正删除 */
async function rewriteRoom(h, roomId, patch, omit) {
  const doc = await h.room(roomId);
  const data = Object.assign({}, doc, patch || {});
  delete data._id;
  for (const k of omit || []) delete data[k];
  await h.db.collection('rooms').doc(roomId).set({ data });
  return h.room(roomId);
}

/** 捕获 console.error 后执行任务，返回 { out, logs } */
async function runCaptured(fn) {
  const logs = [];
  const orig = console.error;
  console.error = (...args) => logs.push(args);
  try {
    const out = await fn();
    return { out, logs };
  } finally {
    console.error = orig;
  }
}

/** 按 reason 取 [STATE_DRIFT] 日志载荷 */
function drifts(logs, reason) {
  return logs
    .filter((a) => a[0] === '[STATE_DRIFT]' && a[1] && a[1].reason === reason)
    .map((a) => a[1]);
}

test('J-14 扩展 ①：缺 hardExpiresAt 的历史房间 → 回填 expiresAt + 1h 并计数', async () => {
  const h = createHarness();
  const room = await h.act('A', 'room.create', { settleMode: 'score' });
  await h.act('B', 'room.join', { code: room.code });

  const expiresAt = h.now() - 2 * H;
  const before = await rewriteRoom(h, room.roomId, { expiresAt }, ['hardExpiresAt']);
  assert.strictEqual(before.hardExpiresAt, undefined, '前置：历史房间确实缺 hardExpiresAt');
  assert.strictEqual(before.expiresAt, expiresAt);

  const { out, logs } = await runCaptured(() => settleTask.run(ctxOf(h)));
  assert.ok(out.J14 >= 1, '缺 hardExpiresAt 应计入 out.J14');

  const missing = drifts(logs, 'missing');
  assert.strictEqual(missing.length, 1, '应打印一条 [STATE_DRIFT] reason=missing');
  assert.strictEqual(missing[0].roomId, room.roomId);
  assert.strictEqual(missing[0].field, 'hardExpiresAt');
  assert.strictEqual(missing[0].expiresAt, expiresAt);
  assert.strictEqual(missing[0].backfilled, expiresAt + H, '日志应回报回填值');

  const after = await h.room(room.roomId);
  assert.strictEqual(after.hardExpiresAt, expiresAt + H, '回填为 expiresAt + 1h（HARD_EXPIRE_GRACE_MS）');
  assert.strictEqual(after.status, 'playing', '回填本身不关闭房间（强拆归 J-10）');
  assert.strictEqual(after.rev, before.rev + 1, '回填走 withRoomTx，按事务约定 rev+1');
});

test('J-14 扩展 ①：回填幂等 → 再跑一轮不重复改、不重复计数、零写入', async () => {
  const h = createHarness();
  const room = await h.act('A', 'room.create', { settleMode: 'score' });
  await h.act('B', 'room.join', { code: room.code });
  const expiresAt = h.now() - 2 * H;
  await rewriteRoom(h, room.roomId, { expiresAt }, ['hardExpiresAt']);

  const first = await runCaptured(() => settleTask.run(ctxOf(h)));
  assert.ok(first.out.J14 >= 1);
  const afterFirst = await h.room(room.roomId);

  const second = await runCaptured(() => settleTask.run(ctxOf(h)));
  assert.strictEqual(second.out.J14, 0, '第二轮巡检不得再报缺字段');
  assert.strictEqual(drifts(second.logs, 'missing').length, 0, '第二轮不得再打 missing 日志');

  const afterSecond = await h.room(room.roomId);
  assert.strictEqual(afterSecond.hardExpiresAt, afterFirst.hardExpiresAt, 'hardExpiresAt 不得被改写');
  assert.strictEqual(afterSecond.rev, afterFirst.rev, '幂等跳过必须零写入（含 rev）');
});

test('J-14 扩展 ①：回填后在 hardExpiresAt 到点时被 J-10 收起（force_expired）', async () => {
  const h = createHarness();
  const room = await h.act('A', 'room.create', { settleMode: 'score' });
  await h.act('B', 'room.join', { code: room.code });
  const expiresAt = h.now() - 2 * H;
  await rewriteRoom(h, room.roomId, { expiresAt }, ['hardExpiresAt']);

  const patrolled = await runCaptured(() => settleTask.run(ctxOf(h)));
  assert.ok(patrolled.out.J14 >= 1);
  const backfilled = await h.room(room.roomId);
  assert.strictEqual(backfilled.hardExpiresAt, expiresAt + H);
  assert.ok(backfilled.hardExpiresAt < h.now(), '前置：回填值已在过去，J-10 应可强解');

  // 同一 tick 的后半段（job-timer 任务顺序 settle → lifecycle）即可收起
  const outLife = await lifecycleTask.run(ctxOf(h));
  assert.strictEqual(outLife.J10, 1, '回填后 J-10 必须能按 hardExpiresAt 强解');
  const closed = await h.room(room.roomId);
  assert.strictEqual(closed.status, 'closed');
  assert.strictEqual(closed.isDeleted, true);
  assert.strictEqual(closed.disbandReason, 'force_expired');
});

test('J-14 扩展 ②：hardExpiresAt 过期超 2h 仍 playing → 告警 stuck_playing 且不强拆', async () => {
  const h = createHarness();
  const room = await h.act('A', 'room.create', { settleMode: 'score' });
  await h.act('B', 'room.join', { code: room.code });
  const now = h.now();
  const hardExpiresAt = now - 3 * H;
  await rewriteRoom(h, room.roomId, { expiresAt: now - 4 * H, hardExpiresAt });

  const { out, logs } = await runCaptured(() => settleTask.run(ctxOf(h)));
  assert.ok(out.J14 >= 1, '卡住房间应计入 out.J14');
  const stuck = drifts(logs, 'stuck_playing');
  assert.strictEqual(stuck.length, 1);
  assert.strictEqual(stuck[0].roomId, room.roomId);
  assert.strictEqual(stuck[0].field, 'hardExpiresAt');
  assert.strictEqual(stuck[0].overdue, now - hardExpiresAt, 'overdue = now - hardExpiresAt');

  const after = await h.room(room.roomId);
  assert.strictEqual(after.status, 'playing', 'J-14 不得强拆（归 J-10）');
  assert.strictEqual(after.hardExpiresAt, hardExpiresAt, 'stuck 分支不得改字段');
  assert.strictEqual(drifts(logs, 'missing').length, 0, '已有 hardExpiresAt 不应误报 missing');
});

test("J-14 扩展 ③：renewState='passed' 但 expiresAt 已过 → 告警 passed_but_expired 且不修改", async () => {
  const h = createHarness();
  const room = await h.act('A', 'room.create', { settleMode: 'score' });
  await h.act('B', 'room.join', { code: room.code });
  const now = h.now();
  const hardExpiresAt = now - H;
  await rewriteRoom(h, room.roomId, {
    expiresAt: now - 2 * H,
    hardExpiresAt,
    renewState: 'passed'
  });

  const { out, logs } = await runCaptured(() => settleTask.run(ctxOf(h)));
  assert.ok(out.J14 >= 1, '旧逻辑残留应计入 out.J14');
  const passed = drifts(logs, 'passed_but_expired');
  assert.strictEqual(passed.length, 1);
  assert.strictEqual(passed[0].roomId, room.roomId);
  assert.strictEqual(passed[0].field, 'renewState');

  const after = await h.room(room.roomId);
  assert.strictEqual(after.renewState, 'passed', 'J-14 不得修改 renewState');
  assert.strictEqual(after.hardExpiresAt, hardExpiresAt);
  assert.strictEqual(after.status, 'playing', '不在此处关闭，交 J-10 按 hardExpiresAt 收起');
});

test('J-14 扩展：合法房间（expiresAt / hardExpiresAt 均未过期）不误报', async () => {
  const h = createHarness();
  const room = await h.act('A', 'room.create', { settleMode: 'score' });
  await h.act('B', 'room.join', { code: room.code });
  const before = await h.room(room.roomId);
  assert.ok(before.expiresAt > h.now());
  assert.ok(before.hardExpiresAt > h.now());

  const { out, logs } = await runCaptured(() => settleTask.run(ctxOf(h)));
  assert.strictEqual(out.J14, 0, '合法房间不得增加 out.J14');
  assert.strictEqual(logs.filter((a) => a[0] === '[STATE_DRIFT]').length, 0, '合法房间不得打 STATE_DRIFT');

  const after = await h.room(room.roomId);
  assert.strictEqual(after.expiresAt, before.expiresAt);
  assert.strictEqual(after.hardExpiresAt, before.hardExpiresAt);
  assert.strictEqual(after.rev, before.rev, '无漂移时零写入');
});

test('J-14 扩展：不受「每 10 分钟抽样」门限影响（非抽样分钟仍能兜住）', async () => {
  const h = createHarness();
  const room = await h.act('A', 'room.create', { settleMode: 'score' });
  await h.act('B', 'room.join', { code: room.code });
  h.advance(60000); // 移出整 10 分钟刻度：旧抽样段整段跳过
  assert.notStrictEqual(Math.floor(h.now() / 60000) % 10, 0, '前置：本轮确实不满足旧抽样门限');
  const expiresAt = h.now() - 2 * H;
  await rewriteRoom(h, room.roomId, { expiresAt }, ['hardExpiresAt']);

  const { out, logs } = await runCaptured(() => settleTask.run(ctxOf(h)));
  assert.ok(out.J14 >= 1, '非抽样分钟也必须兜住缺 hardExpiresAt 的历史房间');
  assert.strictEqual(drifts(logs, 'missing').length, 1);
  const after = await h.room(room.roomId);
  assert.strictEqual(after.hardExpiresAt, expiresAt + H, '回填与抽样门限无关');
});
