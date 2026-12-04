/* 记账域：指定支付 / 指定收取 / 不指定收付 / 记录列表（开发文档 4.8） */
'use strict';

const C = require('../core/constants');
const time = require('../core/time');
const validate = require('../core/validate');
const matching = require('../core/matching');
const { err } = require('../lib/errors');
const { withRoomTx, getDoc, fetchAll, memberId, txMember, isDocNotFound, newId, withoutId } = require('../lib/db');
const guard = require('../lib/guard');
const { emptyPending, mergePending, enqueueCharge, dequeueCharge } = require('../lib/pending');
const { cancelPendingRevokeIfAny } = require('../lib/apply');
const { autoReconcileIfReady } = require('../lib/reconcile');

const { ROOM_STATUS, MEMBER_STATE, RECORD_STATUS, RECORD_TYPE, BATCH_STATUS, DIRECTION, CANCEL_REASON } = C;

function baseRecord(ctx, roomId, seq, now, extra) {
  return Object.assign(
    {
      _id: newId('rec'),
      roomId,
      seq,
      type: RECORD_TYPE.PAY,
      status: RECORD_STATUS.EFFECTIVE,
      amount: 0,
      fromOpenid: null,
      toOpenid: null,
      direction: null,
      batchId: null,
      creatorOpenid: ctx.openid,
      createdAt: now,
      effectiveAt: null,
      confirmedAt: null,
      confirmedBy: null,
      cancelReason: null,
      revokeRequestId: null,
      revokedAt: null,
      note: null
    },
    extra || {}
  );
}

// ── record.pay（付款方发起，提交即生效）
async function recordPay(ctx, payload) {
  const db = ctx.db;
  const now = ctx.now();
  const roomId = payload && payload.roomId;
  const toOpenid = payload && payload.toOpenid;
  const amount = payload && payload.amount;
  if (!roomId) throw err('ERR_INVALID_PARAM');
  const amountErr = validate.amountError(amount);
  if (amountErr) throw err(amountErr);

  let out;
  await withRoomTx(db, roomId, async (tx, room) => {
    guard.assertRoom(room, [ROOM_STATUS.PLAYING]);
    const me = await txMember(tx, roomId, ctx.openid);
    guard.assertActiveMember(me);
    if (!toOpenid) throw err('ERR_TARGET_REQUIRED');
    if (toOpenid === ctx.openid) throw err('ERR_TARGET_REQUIRED');
    const to = await txMember(tx, roomId, toOpenid);
    if (!to || to.state !== MEMBER_STATE.ACTIVE) throw err('ERR_TARGET_LEFT');

    const seq = (room.seq || 0) + 1;
    const record = baseRecord(ctx, roomId, seq, now, {
      type: RECORD_TYPE.PAY,
      status: RECORD_STATUS.EFFECTIVE,
      amount,
      fromOpenid: ctx.openid,
      toOpenid,
      effectiveAt: now
    });
    await tx.collection('records').doc(record._id).set({ data: withoutId(record) });
    await tx.collection('room_members').doc(me._id).update({ data: { netScore: db.command.inc(-amount), updatedAt: now } });
    await tx.collection('room_members').doc(to._id).update({ data: { netScore: db.command.inc(amount), updatedAt: now } });
    const cancelledRevoke = await cancelPendingRevokeIfAny(tx, room, now);
    await tx.collection('rooms').doc(roomId).update({ data: { seq } });
    out = {
      recordId: record._id,
      seq,
      revokedCanceled: cancelledRevoke,
      members: [
        { openid: ctx.openid, netScore: (me.netScore || 0) - amount },
        { openid: toOpenid, netScore: (to.netScore || 0) + amount }
      ]
    };
  });

  return { data: out, rev: null };
}

// ── record.chargeCreate（收款方发起，待付款方确认）
async function chargeCreate(ctx, payload) {
  const db = ctx.db;
  const now = ctx.now();
  const roomId = payload && payload.roomId;
  const fromOpenid = payload && payload.fromOpenid;
  const amount = payload && payload.amount;
  if (!roomId) throw err('ERR_INVALID_PARAM');
  const amountErr = validate.amountError(amount);
  if (amountErr) throw err(amountErr);

  let out;
  await withRoomTx(db, roomId, async (tx, room) => {
    guard.assertRoom(room, [ROOM_STATUS.PLAYING]);
    const me = await txMember(tx, roomId, ctx.openid);
    guard.assertActiveMember(me);
    if (!fromOpenid) throw err('ERR_TARGET_REQUIRED');
    if (fromOpenid === ctx.openid) throw err('ERR_TARGET_REQUIRED');
    const payer = await txMember(tx, roomId, fromOpenid);
    if (!payer || payer.state !== MEMBER_STATE.ACTIVE) throw err('ERR_TARGET_LEFT');
    const chargeCount = (room.pending && room.pending.charge && room.pending.charge.count) || 0;
    if (chargeCount >= C.MAX_PENDING_CHARGES) throw err('ERR_INVALID_PARAM', { reason: 'too_many_charges' });

    const seq = (room.seq || 0) + 1;
    const record = baseRecord(ctx, roomId, seq, now, {
      type: RECORD_TYPE.CHARGE,
      status: RECORD_STATUS.PENDING_CONFIRM,
      amount,
      fromOpenid,
      toOpenid: ctx.openid
    });
    await tx.collection('records').doc(record._id).set({ data: withoutId(record) });
    // 新增记账 → 取消待确认撤回（PRD 4.8.3），再基于「已清空 revoke」的摘要入队
    const cancelledRevoke = await cancelPendingRevokeIfAny(tx, room, now);
    const basePending = cancelledRevoke
      ? mergePending(room.pending, { revoke: null })
      : room.pending;
    const pending = enqueueCharge(basePending, record._id);
    await tx.collection('rooms').doc(roomId).update({ data: { seq, pending: db.command.set(pending) } });
    out = { recordId: record._id, seq, revokedCanceled: cancelledRevoke };
  });
  return { data: out, rev: null };
}

// ── record.chargeRespond（付款方确认/拒绝）
async function chargeRespond(ctx, payload) {
  const db = ctx.db;
  const now = ctx.now();
  const roomId = payload && payload.roomId;
  const recordId = payload && payload.recordId;
  const accept = !!(payload && payload.accept);
  if (!roomId || !recordId) throw err('ERR_INVALID_PARAM');

  let out;
  await withRoomTx(db, roomId, async (tx, room) => {
    guard.assertRoom(room, [ROOM_STATUS.PLAYING]);
    let doc;
    try {
      doc = (await tx.collection('records').doc(recordId).get()).data;
    } catch (e) {
      if (isDocNotFound(e)) throw err('ERR_INVALID_PARAM');
      throw e;
    }
    if (!doc || doc.type !== RECORD_TYPE.CHARGE || doc.status !== RECORD_STATUS.PENDING_CONFIRM) {
      throw err('ERR_INVALID_PARAM', { reason: 'record_not_pending' });
    }
    // 子资源必须属于当前房间，防止跨房改净分（审查报告 P0-1）
    if (doc.roomId !== roomId) throw err('ERR_INVALID_PARAM', { reason: 'room_mismatch' });
    const me = await txMember(tx, roomId, ctx.openid);
    guard.assertActiveMember(me);
    if (doc.fromOpenid !== ctx.openid) throw err('ERR_NOT_MEMBER');

    if (accept) {
      await tx.collection('records').doc(recordId).update({
        data: { status: RECORD_STATUS.EFFECTIVE, effectiveAt: now, confirmedAt: now, confirmedBy: ctx.openid }
      });
      const payer = await txMember(tx, roomId, doc.fromOpenid);
      const payee = await txMember(tx, roomId, doc.toOpenid);
      if (!payer || !payee) throw err('ERR_STATE_DRIFT');
      await tx.collection('room_members').doc(payer._id).update({ data: { netScore: db.command.inc(-doc.amount), updatedAt: now } });
      await tx.collection('room_members').doc(payee._id).update({ data: { netScore: db.command.inc(doc.amount), updatedAt: now } });
      out = { status: 'effective', members: [{ openid: payer.openid, netScore: (payer.netScore || 0) - doc.amount }, { openid: payee.openid, netScore: (payee.netScore || 0) + doc.amount }] };
    } else {
      await tx.collection('records').doc(recordId).update({
        data: { status: RECORD_STATUS.REJECTED, cancelReason: CANCEL_REASON.PAYER_REJECT }
      });
      out = { status: 'rejected', members: [] };
    }
    const pending = dequeueCharge(room.pending, recordId);
    await tx.collection('rooms').doc(roomId).update({ data: { pending: db.command.set(pending) } });
  });
  return { data: out, rev: null };
}

// ── record.chargeCancel（发起人取消）
async function chargeCancel(ctx, payload) {
  const db = ctx.db;
  const now = ctx.now();
  const roomId = payload && payload.roomId;
  const recordId = payload && payload.recordId;
  if (!roomId || !recordId) throw err('ERR_INVALID_PARAM');

  await withRoomTx(db, roomId, async (tx, room) => {
    guard.assertRoom(room, [ROOM_STATUS.PLAYING]);
    let doc;
    try {
      doc = (await tx.collection('records').doc(recordId).get()).data;
    } catch (e) {
      if (isDocNotFound(e)) throw err('ERR_INVALID_PARAM');
      throw e;
    }
    if (!doc || doc.status !== RECORD_STATUS.PENDING_CONFIRM) throw err('ERR_INVALID_PARAM');
    if (doc.roomId !== roomId) throw err('ERR_INVALID_PARAM', { reason: 'room_mismatch' });
    const me = await txMember(tx, roomId, ctx.openid);
    guard.assertActiveMember(me);
    if (doc.creatorOpenid !== ctx.openid || doc.toOpenid !== ctx.openid) throw err('ERR_NOT_MEMBER');
    await tx.collection('records').doc(recordId).update({
      data: { status: RECORD_STATUS.CANCELLED, cancelReason: CANCEL_REASON.USER_CANCEL }
    });
    const pending = dequeueCharge(room.pending, recordId);
    await tx.collection('rooms').doc(roomId).update({ data: { pending: db.command.set(pending) } });
  });
  return { data: { status: 'cancelled' }, rev: null };
}

function recomputeBatch(entries) {
  const t = matching.batchTotals(entries);
  return { entries, creditTotal: t.creditTotal, debitTotal: t.debitTotal, diff: t.diff };
}

// ── record.unspecifiedSubmit（提交/修改本人不指定收付）
async function unspecifiedSubmit(ctx, payload) {
  const db = ctx.db;
  const now = ctx.now();
  const roomId = payload && payload.roomId;
  const direction = payload && payload.direction;
  const amount = payload && payload.amount;
  const replaceRecordId = payload && payload.replaceRecordId;
  if (!roomId) throw err('ERR_INVALID_PARAM');
  if (!validate.isValidDirection(direction)) throw err('ERR_INVALID_PARAM');
  const amountErr = validate.amountError(amount);
  if (amountErr) throw err(amountErr);

  let out;
  await withRoomTx(db, roomId, async (tx, room) => {
    guard.assertRoom(room, [ROOM_STATUS.PLAYING]);
    const me = await txMember(tx, roomId, ctx.openid);
    guard.assertActiveMember(me);

    let batch = null;
    if (room.activeBatchId) {
      try {
        batch = (await tx.collection('batches').doc(room.activeBatchId).get()).data;
      } catch (e) {
        if (!isDocNotFound(e)) throw e;
      }
      if (batch && batch.status !== BATCH_STATUS.COLLECTING) batch = null;
    }

    let entries = batch ? (batch.entries || []).slice() : [];
    let noWin = batch ? (batch.noWinOpenids || []).slice() : [];
    const existing = entries.find((e) => e.openid === ctx.openid);
    if (existing && !replaceRecordId) throw err('ERR_BATCH_ALREADY_INPUT');

    // 修改：等价「撤回 + 重提」（D-10），客户端一次交互
    if (replaceRecordId) {
      if (!existing || existing.recordId !== replaceRecordId) throw err('ERR_BATCH_NOT_FOUND');
      await tx.collection('records').doc(replaceRecordId).update({
        data: { status: RECORD_STATUS.CANCELLED, cancelReason: CANCEL_REASON.USER_CANCEL }
      });
      entries = entries.filter((e) => e.recordId !== replaceRecordId);
    }
    noWin = noWin.filter((oid) => oid !== ctx.openid);

    const seq = (room.seq || 0) + 1;
    const recordId = newId('rec');
    const record = baseRecord(ctx, roomId, seq, now, {
      _id: recordId,
      type: RECORD_TYPE.UNSPECIFIED,
      status: RECORD_STATUS.PENDING_RECONCILE,
      amount,
      direction,
      batchId: batch ? batch._id : null
    });

    let batchId = batch ? batch._id : null;
    let deadlineAt = batch ? batch.deadlineAt : now + C.BATCH_WINDOW_MS;
    let activeBatchId = room.activeBatchId || null;

    if (!batch) {
      batchId = newId('bat');
      activeBatchId = batchId;
      await tx.collection('batches').doc(batchId).set({
        data: {
          roomId,
          status: BATCH_STATUS.COLLECTING,
          initiatorOpenid: ctx.openid,
          createdAt: now,
          deadlineAt,
          closedAt: null,
          closeTrigger: null,
          creditTotal: 0,
          debitTotal: 0,
          diff: 0,
          entries: [],
          noWinOpenids: [],
          matchings: [],
          applyCursor: null,
          appliedAt: null,
          applyError: null
        }
      });
      entries = [];
    }

    record.batchId = batchId;
    entries.push({ openid: ctx.openid, recordId, direction, amount, seq });
    const totals = recomputeBatch(entries);
    await tx.collection('records').doc(recordId).set({ data: withoutId(record) });
    await tx.collection('batches').doc(batchId).update({
      data: {
        entries: totals.entries,
        creditTotal: totals.creditTotal,
        debitTotal: totals.debitTotal,
        diff: totals.diff,
        noWinOpenids: noWin
      }
    });
    // 不指定收付同样属于「新增记账」→ 取消待确认撤回（PRD 4.8.3）
    const cancelledRevoke = await cancelPendingRevokeIfAny(tx, room, now);
    const basePending = cancelledRevoke
      ? mergePending(room.pending, { revoke: null })
      : room.pending;
    const pending = mergePending(basePending, {
      batch: { batchId, status: BATCH_STATUS.COLLECTING, deadlineAt }
    });
    await tx.collection('rooms').doc(roomId).update({ data: { seq, activeBatchId, pending: db.command.set(pending) } });
    out = { recordId, batchId, batchDeadlineAt: deadlineAt, autoReconciled: false, revokedCanceled: cancelledRevoke };
  });

  // 提交后检查自动对账门槛（PRD 4.7.3）
  out.autoReconciled = await autoReconcileIfReady(ctx, roomId);
  return { data: out, rev: null };
}

// ── record.unspecifiedWithdraw（撤回本人本批输入）
async function unspecifiedWithdraw(ctx, payload) {
  const db = ctx.db;
  const now = ctx.now();
  const roomId = payload && payload.roomId;
  const batchId = payload && payload.batchId;
  if (!roomId) throw err('ERR_INVALID_PARAM');

  let out = { closed: false };
  await withRoomTx(db, roomId, async (tx, room) => {
    guard.assertRoom(room, [ROOM_STATUS.PLAYING]);
    const me = await txMember(tx, roomId, ctx.openid);
    guard.assertActiveMember(me);
    const id = batchId || room.activeBatchId;
    if (!id) throw err('ERR_BATCH_NOT_FOUND');
    let batch;
    try {
      batch = (await tx.collection('batches').doc(id).get()).data;
    } catch (e) {
      if (isDocNotFound(e)) throw err('ERR_BATCH_NOT_FOUND');
      throw e;
    }
    if (!batch || batch.status !== BATCH_STATUS.COLLECTING) throw err('ERR_BATCH_NOT_COLLECTING');
    if (batch.roomId !== roomId || room.activeBatchId !== id) throw err('ERR_BATCH_NOT_FOUND');
    const mine = (batch.entries || []).find((e) => e.openid === ctx.openid);
    if (!mine) throw err('ERR_BATCH_NOT_FOUND');

    await tx.collection('records').doc(mine.recordId).update({
      data: { status: RECORD_STATUS.CANCELLED, cancelReason: CANCEL_REASON.USER_CANCEL }
    });
    const entries = (batch.entries || []).filter((e) => e.openid !== ctx.openid);
    if (entries.length === 0) {
      await tx.collection('batches').doc(id).update({
        data: {
          ...recomputeBatch([]),
          status: BATCH_STATUS.CANCELLED,
          closeTrigger: 'empty',
          closedAt: now,
          appliedAt: now
        }
      });
      await tx.collection('rooms').doc(roomId).update({
        data: { activeBatchId: null, pending: db.command.set(mergePending(room.pending, { batch: null })) }
      });
      out = { closed: true };
      return;
    }
    const totals = recomputeBatch(entries);
    await tx.collection('batches').doc(id).update({ data: totals });
    await tx.collection('rooms').doc(roomId).update({
      data: {
        pending: db.command.set(
          mergePending(room.pending, {
            batch: { batchId: id, status: BATCH_STATUS.COLLECTING, deadlineAt: batch.deadlineAt }
          })
        )
      }
    });
    out = { closed: false };
  });
  if (!out.closed) out.autoReconciled = await autoReconcileIfReady(ctx, roomId);
  return { data: out, rev: null };
}

// ── record.noWin（申报本批无输赢）
async function noWin(ctx, payload) {
  const db = ctx.db;
  const now = ctx.now();
  const roomId = payload && payload.roomId;
  const batchId = payload && payload.batchId;
  if (!roomId) throw err('ERR_INVALID_PARAM');

  let out = { closed: false };
  await withRoomTx(db, roomId, async (tx, room) => {
    guard.assertRoom(room, [ROOM_STATUS.PLAYING]);
    const me = await txMember(tx, roomId, ctx.openid);
    guard.assertActiveMember(me);
    const id = batchId || room.activeBatchId;
    if (!id) throw err('ERR_BATCH_NOT_FOUND');
    let batch;
    try {
      batch = (await tx.collection('batches').doc(id).get()).data;
    } catch (e) {
      if (isDocNotFound(e)) throw err('ERR_BATCH_NOT_FOUND');
      throw e;
    }
    if (!batch || batch.status !== BATCH_STATUS.COLLECTING) throw err('ERR_BATCH_NOT_COLLECTING');
    if (batch.roomId !== roomId || room.activeBatchId !== id) throw err('ERR_BATCH_NOT_FOUND');

    const mine = (batch.entries || []).find((e) => e.openid === ctx.openid);
    const entries = (batch.entries || []).filter((e) => e.openid !== ctx.openid);
    if (mine) {
      await tx.collection('records').doc(mine.recordId).update({
        data: { status: RECORD_STATUS.CANCELLED, cancelReason: CANCEL_REASON.NO_WIN }
      });
    }
    const noWinIds = Array.from(new Set((batch.noWinOpenids || []).concat(ctx.openid)));

    if (entries.length === 0) {
      await tx.collection('batches').doc(id).update({
        data: {
          ...recomputeBatch([]),
          noWinOpenids: noWinIds,
          status: BATCH_STATUS.CANCELLED,
          closeTrigger: 'empty',
          closedAt: now,
          appliedAt: now
        }
      });
      await tx.collection('rooms').doc(roomId).update({
        data: { activeBatchId: null, pending: db.command.set(mergePending(room.pending, { batch: null })) }
      });
      out = { closed: true };
      return;
    }
    const totals = recomputeBatch(entries);
    await tx.collection('batches').doc(id).update({ data: { ...totals, noWinOpenids: noWinIds } });
    await tx.collection('rooms').doc(roomId).update({
      data: {
        pending: db.command.set(
          mergePending(room.pending, {
            batch: { batchId: id, status: BATCH_STATUS.COLLECTING, deadlineAt: batch.deadlineAt }
          })
        )
      }
    });
    out = { closed: false };
  });
  if (!out.closed) out.autoReconciled = await autoReconcileIfReady(ctx, roomId);
  return { data: out, rev: null };
}

// ── record.list（分页 + 只看自己）
async function recordList(ctx, payload) {
  const db = ctx.db;
  const roomId = payload && payload.roomId;
  if (!roomId) throw err('ERR_INVALID_PARAM');
  const room = await getDoc(db, 'rooms', roomId);
  if (!room) throw err('ERR_ROOM_NOT_FOUND');
  const me = await getDoc(db, 'room_members', memberId(roomId, ctx.openid));
  if (!me) throw err('ERR_NOT_MEMBER');
  const limit = Math.min(C.RECORD_PAGE_MAX, Math.max(1, Number((payload && payload.limit) || C.RECORD_PAGE_SIZE)));
  const beforeSeq = payload && payload.beforeSeq ? Number(payload.beforeSeq) : null;
  const onlyMine = !!(payload && payload.onlyMine);

  // 本人参与的对账批次（整批可见，D-11 / 14.3-3）
  let myBatchIds = [];
  if (onlyMine) {
    const batches = await fetchAll(() => db.collection('batches').where({ roomId }), { pageSize: 50, maxPages: 20 });
    myBatchIds = batches
      .filter(
        (b) =>
          (b.entries || []).some((e) => e.openid === ctx.openid) ||
          (b.noWinOpenids || []).indexOf(ctx.openid) >= 0
      )
      .map((b) => b._id);
  }

  const all = await fetchAll(
    () =>
      db
        .collection('records')
        .where(beforeSeq ? { roomId, seq: db.command.lt(beforeSeq) } : { roomId })
        .orderBy('seq', 'desc'),
    { pageSize: 100, maxPages: 50 }
  );

  const filtered = onlyMine
    ? all.filter(
        (r) =>
          r.creatorOpenid === ctx.openid ||
          r.fromOpenid === ctx.openid ||
          r.toOpenid === ctx.openid ||
          (r.batchId && myBatchIds.indexOf(r.batchId) >= 0)
      )
    : all;

  const page = filtered.slice(0, limit);
  const nextBeforeSeq = page.length ? page[page.length - 1].seq : null;
  return {
    data: { list: page, nextBeforeSeq: filtered.length > limit ? nextBeforeSeq : null, total: filtered.length },
    rev: room.rev
  };
}

module.exports = {
  'record.list': recordList,
  'record.pay': recordPay,
  'record.chargeCreate': chargeCreate,
  'record.chargeRespond': chargeRespond,
  'record.chargeCancel': chargeCancel,
  'record.unspecifiedSubmit': unspecifiedSubmit,
  'record.unspecifiedWithdraw': unspecifiedWithdraw,
  'record.noWin': noWin
};
