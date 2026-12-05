/* 续期 / 到期新规则回归锁（2026-12 裁决）
 *   规则：到期 +24h 续期、通过后 renewState 复位 'none' 且可再次续期；
 *         hardExpiresAt = expiresAt + 1h，越过即 J-10 强制解散（force_expired）；
 *         取消「到期无在线立即解散」与「48h 强制解散」。
 */
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { createHarness } = require('../helpers/harness');
const lifecycleTask = require('../../cloudfunctions/job-timer/tasks/lifecycle');

const H = 3600000;
const DAY = 24 * H;

function ctxOf(h) {
  return { db: h.db, now: h.now };
}

/** 推进到房间到期前 1 分钟并刷新在线心跳（ONLINE_TTL_MS=90s） */
async function onlineAtExpiry(h, room) {
  const r = await h.room(room.roomId);
  h.setNow(r.expiresAt - 60000);
  await h.act('A', 'room.heartbeat', { roomId: room.roomId, page: 'room' });
  await h.act('B', 'room.heartbeat', { roomId: room.roomId, page: 'room' });
  h.advance(61000);
}

test('续期全票通过：renewState 复位 none / expiresAt=通过时刻+24h / hardExpiresAt=+1h / renewPassedAt 留痕', async () => {
  const h = createHarness();
  const room = await h.act('A', 'room.create', { settleMode: 'score' });
  await h.act('B', 'room.join', { code: room.code });

  const created = await h.room(room.roomId);
  assert.strictEqual(created.expiresAt, h.now() + DAY, '创建：expiresAt = now + 24h');
  assert.strictEqual(created.hardExpiresAt, created.expiresAt + H, '创建：hardExpiresAt = expiresAt + 1h');

  await onlineAtExpiry(h, room);
  const out8 = await lifecycleTask.run(ctxOf(h));
  assert.strictEqual(out8.J8, 1);
  let roomDoc = await h.room(room.roomId);
  assert.strictEqual(roomDoc.renewState, 'pending');
  assert.strictEqual(roomDoc.hardExpiresAt, roomDoc.expiresAt + H, '发起续期时维护 hardExpiresAt = expiresAt + 1h');

  const passedAt = h.now();
  assert.strictEqual((await h.act('A', 'room.renewRespond', { roomId: room.roomId, accept: true })).status, 'pending');
  assert.strictEqual((await h.act('B', 'room.renewRespond', { roomId: room.roomId, accept: true })).status, 'passed');

  roomDoc = await h.room(room.roomId);
  assert.strictEqual(roomDoc.renewState, 'none', '通过后必须复位 none（否则第二轮永不再续期）');
  assert.strictEqual(roomDoc.renewPassedAt, passedAt, '通过时刻留痕');
  assert.strictEqual(roomDoc.expiresAt, passedAt + DAY, 'expiresAt = 本次续期通过时刻 + 24h');
  assert.strictEqual(roomDoc.hardExpiresAt, roomDoc.expiresAt + H, 'hardExpiresAt = expiresAt + 1h');
  assert.strictEqual(roomDoc.pending.renew, null);
  assert.strictEqual(roomDoc.status, 'playing');
});

test('第二轮续期回归锁：顺延后的新 expiresAt 到期仍能再次发起并通过（原 bug：renewState 卡在 passed）', async () => {
  const h = createHarness();
  const room = await h.act('A', 'room.create', { settleMode: 'score' });
  await h.act('B', 'room.join', { code: room.code });

  // 第一轮：全票通过
  await onlineAtExpiry(h, room);
  assert.strictEqual((await lifecycleTask.run(ctxOf(h))).J8, 1);
  await h.act('A', 'room.renewRespond', { roomId: room.roomId, accept: true });
  await h.act('B', 'room.renewRespond', { roomId: room.roomId, accept: true });
  const first = await h.room(room.roomId);
  assert.strictEqual(first.renewState, 'none');
  assert.strictEqual(first.expiresAt, h.now() + DAY);

  // 第二轮：新的 expiresAt 到期，仍应发起续期
  await onlineAtExpiry(h, room);
  const out8 = await lifecycleTask.run(ctxOf(h));
  assert.strictEqual(out8.J8, 1, '第二轮必须再次发起续期（原实现 J8 恒为 0）');
  let roomDoc = await h.room(room.roomId);
  assert.strictEqual(roomDoc.renewState, 'pending');
  assert.deepStrictEqual([...roomDoc.pending.renew.requiredOpenids].sort(), ['A', 'B']);
  assert.strictEqual(roomDoc.hardExpiresAt, roomDoc.expiresAt + H);

  // 第二轮全票通过
  const passedAt = h.now();
  await h.act('A', 'room.renewRespond', { roomId: room.roomId, accept: true });
  assert.strictEqual((await h.act('B', 'room.renewRespond', { roomId: room.roomId, accept: true })).status, 'passed');
  roomDoc = await h.room(room.roomId);
  assert.strictEqual(roomDoc.renewState, 'none');
  assert.strictEqual(roomDoc.expiresAt, passedAt + DAY);
  assert.strictEqual(roomDoc.hardExpiresAt, roomDoc.expiresAt + H);
  assert.strictEqual(roomDoc.status, 'playing');
  assert.strictEqual(roomDoc.isDeleted, false);
});

test('到期后 1h 宽限内仍 playing；越过 hardExpiresAt 由 J-10 强制解散（force_expired）', async () => {
  const h = createHarness();
  const room = await h.act('A', 'room.create', { settleMode: 'score' });
  await h.act('B', 'room.join', { code: room.code });

  await onlineAtExpiry(h, room);
  const out8 = await lifecycleTask.run(ctxOf(h));
  assert.strictEqual(out8.J8, 1);
  const starting = await h.room(room.roomId);
  assert.ok(h.now() > starting.expiresAt, '已过期');
  assert.ok(h.now() < starting.hardExpiresAt, '仍在 1h 宽限内');

  // 30 分钟后续期无人响应 → J-9 failed，但宽限内房间仍 playing
  h.advance(31 * 60000);
  const out9 = await lifecycleTask.run(ctxOf(h));
  assert.strictEqual(out9.J9, 1);
  let roomDoc = await h.room(room.roomId);
  assert.strictEqual(roomDoc.renewState, 'failed');
  assert.strictEqual(roomDoc.status, 'playing');
  assert.strictEqual(roomDoc.isDeleted, false);
  assert.strictEqual(out9.J10, 0, '宽限期内不得强解');

  // 越过 hardExpiresAt（= expiresAt + 1h）→ J-10 强制解散
  h.setNow(roomDoc.hardExpiresAt + 1000);
  const out10 = await lifecycleTask.run(ctxOf(h));
  assert.strictEqual(out10.J10, 1);
  roomDoc = await h.room(room.roomId);
  assert.strictEqual(roomDoc.status, 'closed');
  assert.strictEqual(roomDoc.isDeleted, true);
  assert.strictEqual(roomDoc.disbandReason, 'force_expired');
});

test('无人在线到期不再立即解散；1h 后 J-10 强解（不再产生 auto_no_online）', async () => {
  const h = createHarness();
  const room = await h.act('A', 'room.create', { settleMode: 'score' });
  await h.act('B', 'room.join', { code: room.code });
  const created = await h.room(room.roomId);
  h.setNow(created.expiresAt + 1000); // 无心跳 → 无人在线

  const out7 = await lifecycleTask.run(ctxOf(h));
  assert.strictEqual(out7.J7, 1, '到期无在线只计数等待硬到期');
  assert.strictEqual(out7.J10, 0);
  let roomDoc = await h.room(room.roomId);
  assert.strictEqual(roomDoc.status, 'playing', '新规则：到期无人在线不再立即解散');
  assert.strictEqual(roomDoc.isDeleted, false);
  assert.strictEqual(roomDoc.renewState, 'none');
  assert.notStrictEqual(roomDoc.disbandReason, 'auto_no_online');

  h.setNow(roomDoc.hardExpiresAt + 1000);
  const out10 = await lifecycleTask.run(ctxOf(h));
  assert.strictEqual(out10.J10, 1);
  roomDoc = await h.room(room.roomId);
  assert.strictEqual(roomDoc.isDeleted, true);
  assert.strictEqual(roomDoc.disbandReason, 'force_expired');
  const code = (await h.db.collection('room_codes').doc(room.code).get()).data;
  assert.strictEqual(code.state, 'released');
  assert.strictEqual((await h.members(room.roomId)).length, 0, '强解后实时成员数据清空');
});

test('存量数据兜底：历史 renewState=passed 房间不再永久存活，新 J-10 到期强解', async () => {
  const h = createHarness();
  const room = await h.act('A', 'room.create', { settleMode: 'score' });
  await h.act('B', 'room.join', { code: room.code });
  const created = await h.room(room.roomId);

  // 旧实现遗留：续期通过后 renewState 永久 'passed'，hardExpiresAt 为旧口径（此处已越过）
  await h.db.collection('rooms').doc(room.roomId).update({
    data: {
      renewState: 'passed',
      renewPassedAt: created.createdAt + DAY,
      expiresAt: created.createdAt + 2 * DAY,
      hardExpiresAt: created.createdAt + 2 * DAY + H
    }
  });
  h.setNow(created.createdAt + 2 * DAY + 2 * H); // 越过存量 hardExpiresAt

  const out = await lifecycleTask.run(ctxOf(h));
  assert.strictEqual(out.J7, 0, 'passed 不再参与续期发起');
  assert.strictEqual(out.J10, 1, '新 J-10 不得再排除 renewState=passed');
  const roomDoc = await h.room(room.roomId);
  assert.strictEqual(roomDoc.status, 'closed');
  assert.strictEqual(roomDoc.isDeleted, true);
  assert.strictEqual(roomDoc.disbandReason, 'force_expired');
});

test('J-9 超时失败：并发关闭后不把陈旧 pending 写回已关闭房间', async () => {
  const h = createHarness();
  const room = await h.act('A', 'room.create', { settleMode: 'score' });
  await h.act('B', 'room.join', { code: room.code });
  await onlineAtExpiry(h, room);
  assert.strictEqual((await lifecycleTask.run(ctxOf(h))).J8, 1);
  h.advance(31 * 60000); // 续期窗口已过，J-9 待处理

  // 构造「J-9 扫描拿到 pending 快照后、事务写回前房间被 closeRoom 关闭」的并发窗口
  const origCollection = h.db.collection.bind(h.db);
  let injected = false;
  h.db.collection = function (name) {
    const col = origCollection(name);
    if (name !== 'rooms' || injected) return col;
    const origWhere = col.where.bind(col);
    col.where = function (cond) {
      const q = origWhere(cond);
      if (cond && cond.renewState === 'pending') {
        const origGet = q.get.bind(q);
        q.get = async () => {
          const res = await origGet();
          injected = true;
          // closeRoom 的落库结果：status=closed / isDeleted=true / pending 清空 / deletedAt=30 天后
          await origCollection('rooms')
            .doc(room.roomId)
            .update({
              data: { status: 'closed', isDeleted: true, pending: {}, deletedAt: h.now() + 30 * DAY }
            });
          return res; // 返回关闭前的陈旧快照
        };
      }
      return q;
    };
    return col;
  };

  let out;
  try {
    out = await lifecycleTask.run(ctxOf(h));
  } finally {
    h.db.collection = origCollection;
  }

  assert.strictEqual(injected, true, '应构造出扫描后关闭的并发窗口');
  assert.strictEqual(out.J9, 0, '已关闭房间不得计入 J-9 写回');
  const roomDoc = await h.room(room.roomId);
  assert.strictEqual(roomDoc.status, 'closed');
  assert.strictEqual(roomDoc.isDeleted, true);
  assert.deepStrictEqual(roomDoc.pending, {}, '不得把陈旧 pending.renew 写回已关闭房间');
  assert.strictEqual(roomDoc.renewState, 'pending', 'J-9 不得改写已关闭房间的 renewState');
});
