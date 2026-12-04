/* 对账域：立即/超时对账、重新输入、批次详情（开发文档 4.9、5.3） */
'use strict';

const C = require('../core/constants');
const { err } = require('../lib/errors');
const { withRoomTx, getDoc, memberId, isDocNotFound, listMembers, txMember } = require('../lib/db');
const { mergePending } = require('../lib/pending');
const guard = require('../lib/guard');
const { buildBatchView } = require('../lib/view');
const { reconcileBatch } = require('../lib/reconcile');

const { ROOM_STATUS, BATCH_STATUS, RECORD_STATUS, CANCEL_REASON } = C;

async function reconcile(ctx, payload) {
  const db = ctx.db;
  const roomId = payload && payload.roomId;
  const batchId = payload && payload.batchId;
  const rawTrigger = (payload && payload.trigger) || 'manual';
  const trigger = ['manual', 'timeout', 'all_responded'].indexOf(rawTrigger) >= 0 ? rawTrigger : 'manual';
  if (!roomId || !batchId) throw err('ERR_INVALID_PARAM');
  const room = await getDoc(db, 'rooms', roomId);
  guard.assertRoom(room, [ROOM_STATUS.PLAYING]);
  const me = await getDoc(db, 'room_members', memberId(roomId, ctx.openid));
  if (!me) throw err('ERR_NOT_MEMBER');
  const batch = await getDoc(db, 'batches', batchId);
  if (!batch || batch.roomId !== roomId) throw err('ERR_BATCH_NOT_FOUND');
  // 重复触发：幂等返回已结束，不报错（开发文档 4.9.1 响应枚举）
  if (batch.status !== BATCH_STATUS.COLLECTING) {
    return { data: { result: 'already_closed', applied: true }, rev: null };
  }
  const out = await reconcileBatch(ctx, room, batch, trigger);
  return { data: out, rev: null };
}

async function reinput(ctx, payload) {
  const db = ctx.db;
  const now = ctx.now();
  const roomId = payload && payload.roomId;
  const batchId = payload && payload.batchId;
  if (!roomId || !batchId) throw err('ERR_INVALID_PARAM');

  await withRoomTx(db, roomId, async (tx, room) => {
    guard.assertRoom(room, [ROOM_STATUS.PLAYING]);
    const me = await txMember(tx, roomId, ctx.openid);
    guard.assertActiveMember(me);
    let batch;
    try {
      batch = (await tx.collection('batches').doc(batchId).get()).data;
    } catch (e) {
      if (isDocNotFound(e)) throw err('ERR_BATCH_NOT_FOUND');
      throw e;
    }
    if (!batch || batch.status !== BATCH_STATUS.COLLECTING) throw err('ERR_BATCH_NOT_COLLECTING');
    if (batch.roomId !== roomId || room.activeBatchId !== batchId) throw err('ERR_BATCH_NOT_FOUND');

    for (const entry of batch.entries || []) {
      await tx.collection('records').doc(entry.recordId).update({
        data: { status: RECORD_STATUS.CANCELLED, cancelReason: CANCEL_REASON.REINPUT }
      });
    }
    await tx.collection('batches').doc(batchId).update({
      data: {
        status: BATCH_STATUS.CANCELLED,
        closeTrigger: 'reinput',
        closedAt: now,
        appliedAt: now,
        entries: [],
        creditTotal: 0,
        debitTotal: 0,
        diff: 0
      }
    });
    await tx.collection('rooms').doc(roomId).update({
      data: { activeBatchId: null, pending: db.command.set(mergePending(room.pending, { batch: null })) }
    });
  });
  return { data: { ok: true }, rev: null };
}

async function batchGet(ctx, payload) {
  const db = ctx.db;
  const roomId = payload && payload.roomId;
  if (!roomId) throw err('ERR_INVALID_PARAM');
  const room = await getDoc(db, 'rooms', roomId);
  if (!room) throw err('ERR_ROOM_NOT_FOUND');
  const me = await getDoc(db, 'room_members', memberId(roomId, ctx.openid));
  if (!me) throw err('ERR_NOT_MEMBER');
  const batchId = (payload && payload.batchId) || room.activeBatchId;
  if (!batchId) return { data: { batch: null, participants: [], matchings: [] }, rev: room.rev };
  const batch = await getDoc(db, 'batches', batchId);
  if (!batch) throw err('ERR_BATCH_NOT_FOUND');
  const members = await listMembers(db, roomId);
  const view = buildBatchView(batch, members);
  view.participants = view.participants.map((p) => Object.assign({}, p, { isMe: p.openid === ctx.openid }));
  return { data: view, rev: room.rev };
}

module.exports = {
  'batch.reconcile': reconcile,
  'batch.reinput': reinput,
  'batch.get': batchGet
};
