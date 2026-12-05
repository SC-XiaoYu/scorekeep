/* 房间域：create/join/get/heartbeat/leave/exit/mine/dissolve/renew（开发文档 4.7、4.12） */
'use strict';

const C = require('../core/constants');
const time = require('../core/time');
const validate = require('../core/validate');
const { err } = require('../lib/errors');
const {
  withRoomTx,
  getDoc,
  fetchAll,
  listMembers,
  memberId,
  txMember,
  isDocNotFound,
  newId
} = require('../lib/db');
const { allocCode, releaseCode } = require('../lib/code');
const { touchPresence, onlineOpenids, onlineCount } = require('../lib/presence');
const { emptyPending } = require('../lib/pending');
const guard = require('../lib/guard');
const { buildRoomView } = require('../lib/view');
const { closeRoom, purgeRoomData } = require('../lib/lifecycle');
const { autoReconcileIfReady } = require('../lib/reconcile');

const { ROOM_STATUS, MEMBER_STATE, RECORD_STATUS, BATCH_STATUS, CANCEL_REASON, DISBAND_REASON, SETTLE_MODE } = C;

// ── room.create
async function createRoom(ctx, payload) {
  const db = ctx.db;
  const now = ctx.now();
  const settleMode = payload && payload.settleMode;
  if (!validate.isValidSettleMode(settleMode)) throw err('ERR_SETTLE_MODE_REQUIRED');

  let unitPriceCents = null;
  if (settleMode === SETTLE_MODE.MONEY) {
    const price = payload.unitPriceCents;
    if (price === null || price === undefined) throw err('ERR_PRICE_REQUIRED');
    if (!validate.isValidUnitPriceCents(price)) {
      throw err(price > C.MAX_PRICE_CENTS ? 'ERR_PRICE_FORMAT' : 'ERR_PRICE_REQUIRED');
    }
    unitPriceCents = price;
  }

  const roomId = newId('r');
  const user = ctx.user || (await getDoc(db, 'users', ctx.openid));
  let code = null;

  await db.runTransaction(async (tx) => {
    code = await allocCode(tx, roomId, now);
    await tx.collection('rooms').doc(roomId).set({
      data: {
        code,
        ownerOpenid: ctx.openid,
        settleMode,
        unitPriceCents,
        status: ROOM_STATUS.PLAYING,
        memberCount: 1,
        memberOpenids: [ctx.openid],
        activeCount: 1,
        seq: 0,
        rev: 0,
        activeBatchId: null,
        activeRevokeId: null,
        activeSettlementId: null,
        activeDissolveId: null,
        pending: emptyPending(),
        createdAt: now,
        lastActivityAt: now,
        expiresAt: now + C.ROOM_TTL_MS,
        hardExpiresAt: now + C.ROOM_TTL_MS + C.HARD_EXPIRE_GRACE_MS,
        renewState: 'none',
        ownerDissolveCooldownUntil: null,
        settledAt: null,
        settleExpiresAt: null,
        forceDeleteAt: null,
        disbandedAt: null,
        disbandReason: null,
        isDeleted: false,
        deletedAt: null,
        frozenAt: null,
        qrFileID: null
      }
    });
    await tx.collection('room_members').doc(memberId(roomId, ctx.openid)).set({
      data: {
        roomId,
        openid: ctx.openid,
        nickName: (user && user.nickName) || '微信用户',
        avatarFileID: (user && user.avatarFileID) || null,
        isOwner: true,
        netScore: 0,
        state: MEMBER_STATE.ACTIVE,
        joinedAt: now,
        leftAt: null,
        updatedAt: now
      }
    });
  });

  await touchPresence(db, roomId, ctx.openid, 'room', now);
  const room = await getDoc(db, 'rooms', roomId);
  const view = await buildRoomView(db, room, ctx.openid);
  return {
    data: {
      roomId,
      code,
      settleMode,
      unitPriceCents,
      room: view.room,
      me: view.me,
      members: view.members,
      records: [],
      activeBatch: null,
      permissions: view.permissions
    },
    rev: room.rev
  };
}

// ── room.join
async function joinRoom(ctx, payload) {
  const db = ctx.db;
  const now = ctx.now();
  const code = String((payload && payload.code) || '').trim();
  if (!/^\d{6}$/.test(code)) throw err('ERR_NEED_6_DIGITS');

  const codeDoc = await getDoc(db, 'room_codes', code);
  if (!codeDoc || codeDoc.state !== 'occupied') throw err('ERR_ROOM_NOT_FOUND');
  const room = await getDoc(db, 'rooms', codeDoc.roomId);
  if (!room) throw err('ERR_ROOM_NOT_FOUND');
  if (room.isDeleted) throw err('ERR_ROOM_DISBANDED');

  const me = await getDoc(db, 'room_members', memberId(room._id, ctx.openid));
  if (me) {
    // 房态优先于「离场恢复」：已结算/结算中/解散投票中不再把成员复活（审查报告 P0-7）
    if (room.status !== ROOM_STATUS.PLAYING) {
      if (me.state === MEMBER_STATE.LEFT) {
        throw err(room.status === ROOM_STATUS.SETTLED ? 'ERR_ROOM_NOT_JOINABLE' : 'ERR_ROOM_LOCKED');
      }
      await touchPresence(db, room._id, ctx.openid, 'room', now);
      return { data: { roomId: room._id, code: room.code, isMember: true, status: room.status }, rev: room.rev };
    }
    if (me.state === MEMBER_STATE.LEFT) {
      await withRoomTx(db, room._id, async (tx, r) => {
        if (r.status !== ROOM_STATUS.PLAYING) throw err('ERR_ROOM_LOCKED');
        await tx.collection('room_members').doc(me._id).update({
          data: { state: MEMBER_STATE.ACTIVE, leftAt: null, updatedAt: now }
        });
        await tx.collection('rooms').doc(r._id).update({
          data: { activeCount: (r.activeCount || 0) + 1 }
        });
      });
    }
    await touchPresence(db, room._id, ctx.openid, 'room', now);
    return { data: { roomId: room._id, code: room.code, isMember: true, status: room.status }, rev: room.rev };
  }

  if (room.status === ROOM_STATUS.SETTLED) throw err('ERR_ROOM_NOT_JOINABLE');
  if (room.status === ROOM_STATUS.SETTLING || room.status === ROOM_STATUS.DISSOLVING) throw err('ERR_ROOM_LOCKED');
  if ((room.memberCount || 0) >= C.MAX_MEMBERS) throw err('ERR_ROOM_FULL');

  const user = ctx.user || (await getDoc(db, 'users', ctx.openid));
  await withRoomTx(db, room._id, async (tx, r) => {
    if ((r.memberCount || 0) >= C.MAX_MEMBERS) throw err('ERR_ROOM_FULL');
    if (r.status !== ROOM_STATUS.PLAYING) throw err(r.status === ROOM_STATUS.SETTLED ? 'ERR_ROOM_NOT_JOINABLE' : 'ERR_ROOM_LOCKED');
    await tx.collection('room_members').doc(memberId(r._id, ctx.openid)).set({
      data: {
        roomId: r._id,
        openid: ctx.openid,
        nickName: (user && user.nickName) || '微信用户',
        avatarFileID: (user && user.avatarFileID) || null,
        isOwner: false,
        netScore: 0,
        state: MEMBER_STATE.ACTIVE,
        joinedAt: now,
        leftAt: null,
        updatedAt: now
      }
    });
    await tx.collection('rooms').doc(r._id).update({
      data: {
        memberCount: (r.memberCount || 0) + 1,
        memberOpenids: (r.memberOpenids || []).concat(ctx.openid),
        activeCount: (r.activeCount || 0) + 1
      }
    });
  });

  await touchPresence(db, room._id, ctx.openid, 'room', now);
  return { data: { roomId: room._id, code: room.code, isMember: false, status: room.status }, rev: room.rev + 1 };
}

// ── room.get
async function getRoom(ctx, payload) {
  const db = ctx.db;
  const roomId = payload && payload.roomId;
  if (!roomId) throw err('ERR_INVALID_PARAM');
  const room = await getDoc(db, 'rooms', roomId);
  if (!room) throw err('ERR_ROOM_NOT_FOUND');
  if (room.isDeleted) throw err('ERR_ROOM_DISBANDED');
  const me = await getDoc(db, 'room_members', memberId(roomId, ctx.openid));
  if (!me) throw err('ERR_NOT_MEMBER');
  const view = await buildRoomView(db, room, ctx.openid, { recordLimit: 50 });
  return { data: view, rev: room.rev, serverTime: view.serverTime };
}

// ── room.heartbeat
async function heartbeat(ctx, payload) {
  const db = ctx.db;
  const roomId = payload && payload.roomId;
  const page = (payload && payload.page) === 'room' ? 'room' : 'other';
  if (!roomId) throw err('ERR_INVALID_PARAM');
  const room = await getDoc(db, 'rooms', roomId);
  if (!room) throw err('ERR_ROOM_NOT_FOUND');
  if (room.isDeleted) throw err('ERR_ROOM_DISBANDED');
  const me = await getDoc(db, 'room_members', memberId(roomId, ctx.openid));
  if (!me) throw err('ERR_NOT_MEMBER');

  const now = ctx.now();
  // 离场成员不能保持 room 在线状态（CR-15）
  if (me.state !== MEMBER_STATE.ACTIVE) {
    await touchPresence(db, roomId, ctx.openid, 'other', now);
    return {
      data: { serverNow: now, onlineCount: await onlineCount(db, roomId, now), autoReconciled: false },
      rev: null
    };
  }
  await touchPresence(db, roomId, ctx.openid, page, now);

  // 心跳同时充当自动对账条件检查器（PRD 4.7.3、开发文档 4.7.4）
  const autoReconciled = page === 'room' ? await autoReconcileIfReady(ctx, roomId) : false;
  return {
    data: { serverNow: now, onlineCount: await onlineCount(db, roomId, now), autoReconciled },
    rev: null
  };
}

// ── room.leave（返回首页，不退出成员）
async function leaveRoom(ctx, payload) {
  const db = ctx.db;
  const roomId = payload && payload.roomId;
  if (!roomId) throw err('ERR_INVALID_PARAM');
  const room = await getDoc(db, 'rooms', roomId);
  if (!room) throw err('ERR_ROOM_NOT_FOUND');
  if (room.isDeleted) throw err('ERR_ROOM_DISBANDED');
  const me = await getDoc(db, 'room_members', memberId(roomId, ctx.openid));
  if (!me) throw err('ERR_NOT_MEMBER');
  await touchPresence(db, roomId, ctx.openid, 'other', ctx.now());
  return { data: { ok: true }, rev: null };
}

// ── room.exit（主动离场）
async function exitRoom(ctx, payload) {
  const db = ctx.db;
  const now = ctx.now();
  const roomId = payload && payload.roomId;
  if (!roomId) throw err('ERR_INVALID_PARAM');

  const exitResult = await withRoomTx(db, roomId, async (tx, room) => {
    const me = await txMember(tx, roomId, ctx.openid);
    if (!me) throw err('ERR_NOT_MEMBER');
    if (me.state !== MEMBER_STATE.ACTIVE) return;
    if (room.status === ROOM_STATUS.DISSOLVING) throw err('ERR_ROOM_LOCKED');

    const pending = Object.assign({}, room.pending || {});
    let activeBatchId = room.activeBatchId || null;
    let activeSettlementId = room.activeSettlementId || null;
    let activeRevokeId = room.activeRevokeId || null;

    // 1) 取消本人相关的待确认收取（发起 + 被请求）
    let chargeIds = (pending.charge && pending.charge.recordIds) || [];
    const remainCharge = [];
    for (const rid of chargeIds) {
      let doc = null;
      try {
        doc = (await tx.collection('records').doc(rid).get()).data;
      } catch (e) {
        if (!isDocNotFound(e)) throw e;
      }
      if (doc && doc.status === RECORD_STATUS.PENDING_CONFIRM && (doc.fromOpenid === ctx.openid || doc.toOpenid === ctx.openid)) {
        await tx.collection('records').doc(rid).update({
          data: { status: RECORD_STATUS.CANCELLED, cancelReason: CANCEL_REASON.LEFT_ROOM }
        });
      } else if (doc && doc.status === RECORD_STATUS.PENDING_CONFIRM) {
        remainCharge.push(rid);
      }
    }
    pending.charge = { count: remainCharge.length, recordIds: remainCharge };

    // 2) 撤销本人批次输入
    if (activeBatchId) {
      let batch = null;
      try {
        batch = (await tx.collection('batches').doc(activeBatchId).get()).data;
      } catch (e) {
        if (!isDocNotFound(e)) throw e;
      }
      if (batch && batch.status === BATCH_STATUS.COLLECTING) {
        const mine = (batch.entries || []).find((e) => e.openid === ctx.openid);
        const entries = (batch.entries || []).filter((e) => e.openid !== ctx.openid);
        if (mine) {
          await tx.collection('records').doc(mine.recordId).update({
            data: { status: RECORD_STATUS.CANCELLED, cancelReason: CANCEL_REASON.LEFT_ROOM }
          });
        }
        const creditTotal = entries.filter((e) => e.direction === 'credit').reduce((s, e) => s + e.amount, 0);
        const debitTotal = entries.filter((e) => e.direction === 'debit').reduce((s, e) => s + e.amount, 0);
        if (entries.length === 0) {
          await tx.collection('batches').doc(activeBatchId).update({
            data: {
              status: BATCH_STATUS.CANCELLED,
              closeTrigger: 'player_left',
              closedAt: now,
              appliedAt: now,
              entries: [],
              creditTotal: 0,
              debitTotal: 0,
              diff: 0
            }
          });
          activeBatchId = null;
          pending.batch = null;
        } else {
          await tx.collection('batches').doc(activeBatchId).update({
            data: { entries, creditTotal, debitTotal, diff: creditTotal - debitTotal }
          });
        }
      }
    }

    // 3) 本人相关撤回失败（仅发起人或确认人离场才失败，CR-17）
    const rv = pending.revoke;
    const revokeInvolvesMe =
      rv && (rv.initiatorOpenid === ctx.openid || (rv.requiredOpenids || []).indexOf(ctx.openid) >= 0);
    if (revokeInvolvesMe) {
      await tx.collection('revoke_requests').doc(rv.requestId).update({
        data: { status: 'rejected', resolveReason: 'left_room', resolvedAt: now }
      });
      pending.revoke = null;
      activeRevokeId = null;
    }

    // 4) 结算中离场 = 拒绝结算（PRD 14.3-4）
    if (room.status === ROOM_STATUS.SETTLING && activeSettlementId) {
      await tx.collection('settlements').doc(activeSettlementId).update({
        data: { status: 'rejected', resolveReason: 'left_room', resolvedAt: now }
      });
      activeSettlementId = null;
      pending.settlement = null;
    }

    await tx.collection('room_members').doc(me._id).update({
      data: { state: MEMBER_STATE.LEFT, leftAt: now, updatedAt: now }
    });
    const roomPatch = {
      activeCount: Math.max(0, (room.activeCount || 1) - 1),
      activeBatchId,
      activeRevokeId,
      activeSettlementId,
      pending: db.command.set(pending)
    };
    // 仅「结算中被离场取消」需要把房间放回进行中；已结算/进行中保持原状态
    if (room.status === ROOM_STATUS.SETTLING) {
      roomPatch.status = ROOM_STATUS.PLAYING;
      roomPatch.settleExpiresAt = null;
      roomPatch.forceDeleteAt = null;
    }
    let dissolved = false;
    if ((room.status === ROOM_STATUS.PLAYING || room.status === ROOM_STATUS.SETTLING) && roomPatch.activeCount === 0) {
      dissolved = true;
      Object.assign(roomPatch, {
        status: ROOM_STATUS.CLOSED,
        isDeleted: true,
        disbandedAt: now,
        disbandReason: DISBAND_REASON.ALL_LEFT,
        deletedAt: now + C.TOMBSTONE_MS,
        activeBatchId: null,
        activeRevokeId: null,
        activeSettlementId: null,
        activeDissolveId: null,
        pending: db.command.set(emptyPending()),
        activeCount: 0
      });
    }
    await tx.collection('rooms').doc(roomId).update({ data: roomPatch });
    return { dissolved, code: room.code };
  });

  if (exitResult && exitResult.dissolved) {
    await releaseCode(db, exitResult.code, now);
    await purgeRoomData(db, roomId);
    return { data: { ok: true, dissolved: true }, rev: null };
  }

  await touchPresence(db, roomId, ctx.openid, 'other', now);
  // 离场撤销本人输入后，可能让剩余批次满足自动对账条件（PRD 7.4）
  try {
    await autoReconcileIfReady(ctx, roomId);
  } catch (e) {
    if (!e || (e.code !== 'ERR_BATCH_STALE' && e.code !== 'ERR_ROOM_LOCKED')) console.error('[room.exit] auto reconcile', e && e.message);
  }
  return { data: { ok: true, exited: true, dissolved: false }, rev: null };
}

// ── room.mine
async function mineRooms(ctx, payload) {
  const db = ctx.db;
  const limit = Math.min(50, Math.max(1, Number((payload && payload.limit) || 20)));
  const offset = Math.max(0, Number((payload && payload.cursor) || 0));
  const memberships = await fetchAll(
    () => db.collection('room_members').where({ openid: ctx.openid }),
    { pageSize: 100, maxPages: 3 }
  );
  const ids = memberships.map((m) => m.roomId);
  let rooms = [];
  for (let i = 0; i < ids.length; i += 20) {
    const chunk = ids.slice(i, i + 20);
    const res = await db
      .collection('rooms')
      .where({ _id: db.command.in(chunk), isDeleted: false })
      .get();
    rooms = rooms.concat((res && res.data) || []);
  }
  rooms = rooms.filter((r) => r.status !== ROOM_STATUS.CLOSED);
  rooms.sort((a, b) => (b.lastActivityAt || 0) - (a.lastActivityAt || 0));

  const page = rooms.slice(offset, offset + limit);
  const memberMap = {};
  for (const m of memberships) memberMap[m.roomId] = m;

  const list = [];
  for (const room of page) {
    const membersRes = await db.collection('room_members').where({ roomId: room._id }).limit(50).get();
    const members = (membersRes && membersRes.data) || [];
    const others = members
      .filter((m) => m.openid !== ctx.openid)
      .slice(0, 3)
      .map((m) => ({ nickName: m.nickName, avatarFileID: m.avatarFileID || null }));
    const mine = memberMap[room._id];
    list.push({
      roomId: room._id,
      code: room.code,
      status: room.status,
      settleMode: room.settleMode,
      unitPriceCents: room.unitPriceCents,
      myNetScore: (mine && mine.netScore) || 0,
      isOwner: room.ownerOpenid === ctx.openid,
      memberState: mine ? mine.state : 'left',
      memberCount: room.memberCount,
      others,
      lastActivityAt: room.lastActivityAt,
      settledAt: room.settledAt || null
    });
  }
  const nextOffset = offset + limit;
  return { data: { list, nextCursor: nextOffset < rooms.length ? String(nextOffset) : null, removedRoomIds: [] }, rev: null };
}

// ── room.dissolveRequest
async function dissolveRequest(ctx, payload) {
  const db = ctx.db;
  const now = ctx.now();
  const roomId = payload && payload.roomId;
  if (!roomId) throw err('ERR_INVALID_PARAM');

  const room = await getDoc(db, 'rooms', roomId);
  guard.assertRoom(room);
  if (room.ownerOpenid !== ctx.openid) throw err('ERR_DISSOLVE_NOT_OWNER');

  // 兼容旧版本/异常中断留下的 dissolving：单人房已 passed 或仅房主一票时直接补关闭
  if (room.status === ROOM_STATUS.DISSOLVING && room.activeDissolveId) {
    const old = await getDoc(db, 'dissolves', room.activeDissolveId);
    const recoverable =
      old &&
      old.roomId === roomId &&
      old.initiatorOpenid === ctx.openid &&
      (old.status === 'passed' || (old.status === 'pending' && (old.voters || []).length === 1));
    if (recoverable) {
      if (old.status !== 'passed') {
        await db.collection('dissolves').doc(old._id).update({
          data: { status: 'passed', resolvedAt: now }
        });
      }
      await closeRoom(db, room, DISBAND_REASON.OWNER_UNSETTLED, now);
      return {
        data: { dissolveId: old._id, kind: 'owner_unsettled', voters: old.voters || [ctx.openid], autoPassed: true },
        rev: null
      };
    }
    throw err('ERR_ROOM_LOCKED');
  }

  if (room.status === ROOM_STATUS.SETTLED) {
    const dissolveId = newId('dis');
    await db.collection('dissolves').doc(dissolveId).set({
      data: {
        roomId,
        initiatorOpenid: ctx.openid,
        kind: 'owner_settled',
        voters: [ctx.openid],
        approvedOpenids: [ctx.openid],
        rejectedOpenids: [],
        status: 'passed',
        createdAt: now,
        deadlineAt: now,
        resolvedAt: now,
        failCooldownUntil: null
      }
    });
    await closeRoom(db, room, DISBAND_REASON.OWNER_SETTLED, now);
    return { data: { dissolveId, kind: 'owner_settled', autoPassed: true }, rev: null };
  }

  if (room.status !== ROOM_STATUS.PLAYING) throw err('ERR_ROOM_LOCKED');
  guard.assertNoBlockingForDissolve(room, now);

  const presence = await (async () => {
    const res = await db.collection('room_presence').where({ roomId }).limit(100).get();
    return (res && res.data) || [];
  })();
  const activeMembers = await listMembers(db, roomId);
  const activeSet = new Set(activeMembers.filter((m) => m.state === MEMBER_STATE.ACTIVE).map((m) => m.openid));
  const voters = presence
    .filter((p) => guard.isOnline(p, now) && activeSet.has(p.openid))
    .map((p) => p.openid);
  if (voters.indexOf(ctx.openid) === -1) voters.push(ctx.openid);
  const voterSet = Array.from(new Set(voters));

  const dissolveId = newId('dis');
  const sole = voterSet.length === 1;
  await withRoomTx(db, roomId, async (tx, r) => {
    if (r.status !== ROOM_STATUS.PLAYING) throw err('ERR_ROOM_LOCKED');
    if (r.activeDissolveId) throw err('ERR_PENDING_DISSOLVE');
    guard.assertNoBlockingForDissolve(r, now);
    await tx.collection('dissolves').doc(dissolveId).set({
      data: {
        roomId,
        initiatorOpenid: ctx.openid,
        kind: 'owner_unsettled',
        voters: voterSet,
        approvedOpenids: [ctx.openid],
        rejectedOpenids: [],
        // 单人房：直接 passed，避免先写 dissolving 再走二次事务
        status: sole ? 'passed' : 'pending',
        createdAt: now,
        deadlineAt: now + C.DISSOLVE_VOTE_MS,
        resolvedAt: sole ? now : null,
        failCooldownUntil: null
      }
    });
    const roomPatch = sole
      ? {
          status: ROOM_STATUS.CLOSED,
          isDeleted: true,
          disbandedAt: now,
          disbandReason: DISBAND_REASON.OWNER_UNSETTLED,
          deletedAt: now + C.TOMBSTONE_MS,
          activeBatchId: null,
          activeRevokeId: null,
          activeSettlementId: null,
          activeDissolveId: null,
          activeCount: 0,
          pending: db.command.set(emptyPending())
        }
      : {
          status: ROOM_STATUS.DISSOLVING,
          activeDissolveId: dissolveId,
          pending: db.command.set(
            Object.assign({}, r.pending || {}, {
              dissolve: {
                dissolveId,
                initiatorOpenid: ctx.openid,
                voters: voterSet,
                approvedOpenids: [ctx.openid],
                deadlineAt: now + C.DISSOLVE_VOTE_MS,
                kind: 'owner_unsettled'
              }
            })
          )
        };
    await tx.collection('rooms').doc(roomId).update({ data: roomPatch });
  });

  // 单人房在同一事务内直接关闭；事务外只做房号释放与实时数据清理
  if (sole) {
    await releaseCode(db, room.code, now);
    await purgeRoomData(db, roomId);
    return {
      data: { dissolveId, kind: 'owner_unsettled', voters: voterSet, autoPassed: true },
      rev: null
    };
  }

  return {
    data: {
      dissolveId,
      kind: 'owner_unsettled',
      voters: voterSet,
      deadlineAt: now + C.DISSOLVE_VOTE_MS,
      autoPassed: false
    },
    rev: null
  };
}

// ── room.dissolveRespond
async function dissolveRespond(ctx, payload) {
  const db = ctx.db;
  const now = ctx.now();
  const roomId = payload && payload.roomId;
  const dissolveId = payload && payload.dissolveId;
  const accept = !!(payload && payload.accept);
  if (!roomId || !dissolveId) throw err('ERR_INVALID_PARAM');

  const req = await getDoc(db, 'dissolves', dissolveId);
  if (!req || req.roomId !== roomId) throw err('ERR_INVALID_PARAM');
  if (req.status !== 'pending') throw err('ERR_RENEW_CLOSED');
  if ((req.voters || []).indexOf(ctx.openid) === -1) throw err('ERR_NOT_MEMBER');

  let passed = false;
  await withRoomTx(db, roomId, async (tx, room) => {
    const snap = await tx.collection('dissolves').doc(dissolveId).get();
    const d = snap.data;
    if (d.status !== 'pending') return;
    if (accept) {
      const approved = Array.from(new Set((d.approvedOpenids || []).concat(ctx.openid)));
      const all = (d.voters || []).every((oid) => approved.indexOf(oid) >= 0);
      await tx.collection('dissolves').doc(dissolveId).update({
        data: { approvedOpenids: approved, status: all ? 'passed' : 'pending', resolvedAt: all ? now : null }
      });
      if (all) {
        passed = true;
        await tx.collection('rooms').doc(roomId).update({
          data: { pending: db.command.set(Object.assign({}, room.pending || {}, { dissolve: null })) }
        });
      }
    } else {
      const rejected = Array.from(new Set((d.rejectedOpenids || []).concat(ctx.openid)));
      await tx.collection('dissolves').doc(dissolveId).update({
        data: { rejectedOpenids: rejected, status: 'failed', resolvedAt: now, failCooldownUntil: now + C.DISSOLVE_COOLDOWN_MS }
      });
      await tx.collection('rooms').doc(roomId).update({
        data: {
          status: ROOM_STATUS.PLAYING,
          activeDissolveId: null,
          ownerDissolveCooldownUntil: now + C.DISSOLVE_COOLDOWN_MS,
          pending: db.command.set(Object.assign({}, room.pending || {}, { dissolve: null }))
        }
      });
    }
  });

  if (passed) {
    const room = await getDoc(db, 'rooms', roomId);
    await closeRoom(db, room, DISBAND_REASON.OWNER_UNSETTLED, now);
    return { data: { status: 'passed', dissolved: true }, rev: null };
  }
  return { data: { status: accept ? 'pending' : 'failed', dissolved: false }, rev: null };
}

// ── room.renewRespond
async function renewRespond(ctx, payload) {
  const db = ctx.db;
  const now = ctx.now();
  const roomId = payload && payload.roomId;
  const accept = !!(payload && payload.accept);
  if (!roomId) throw err('ERR_INVALID_PARAM');

  let outcome = 'pending';
  await withRoomTx(db, roomId, async (tx, room) => {
    if (room.renewState !== 'pending' || !room.pending || !room.pending.renew) throw err('ERR_RENEW_CLOSED');
    const renew = room.pending.renew;
    if (!renew.deadlineAt || renew.deadlineAt <= now) throw err('ERR_RENEW_CLOSED');
    const me = await txMember(tx, roomId, ctx.openid);
    guard.assertActiveMember(me);
    let presence = null;
    try {
      presence = (await tx.collection('room_presence').doc(`${roomId}_${ctx.openid}`).get()).data;
    } catch (e) {
      presence = null;
    }
    if (!guard.isOnline(presence, now)) throw err('ERR_RENEW_CLOSED', { reason: 'offline' });
    if ((renew.requiredOpenids || []).indexOf(ctx.openid) === -1) throw err('ERR_NOT_MEMBER');
    if (!accept) {
      outcome = 'failed';
      await tx.collection('rooms').doc(roomId).update({
        data: {
          renewState: 'failed',
          pending: db.command.set(Object.assign({}, room.pending, { renew: null }))
        }
      });
      return;
    }
    const approved = Array.from(new Set((renew.approvedOpenids || []).concat(ctx.openid)));
    const all = (renew.requiredOpenids || []).every((oid) => approved.indexOf(oid) >= 0);
    if (all) {
      outcome = 'passed';
      // 新规则（PRD 4.11.1「可再次续期」）：
      //   expiresAt = 本次续期通过时刻 + 24h；hardExpiresAt = expiresAt + 1h；
      //   renewState 复位 'none'（返回体仍报 passed 供前端 toast），下一轮 24h 到期由 J-7/J-8 再次发起。
      const nextExpiresAt = now + C.ROOM_TTL_MS;
      await tx.collection('rooms').doc(roomId).update({
        data: {
          renewState: 'none',
          renewPassedAt: now,
          expiresAt: nextExpiresAt,
          hardExpiresAt: nextExpiresAt + C.HARD_EXPIRE_GRACE_MS,
          pending: db.command.set(Object.assign({}, room.pending, { renew: null }))
        }
      });
    } else {
      await tx.collection('rooms').doc(roomId).update({
        data: {
          pending: db.command.set(
            Object.assign({}, room.pending, {
              renew: Object.assign({}, renew, { approvedOpenids: approved })
            })
          )
        }
      });
    }
  });
  return { data: { status: outcome }, rev: null };
}

// ── room.qrcode（可选：生成小程序码；不可用时由客户端回退为房号卡）
async function roomQrcode(ctx, payload) {
  const db = ctx.db;
  const roomId = payload && payload.roomId;
  if (!roomId) throw err('ERR_INVALID_PARAM');
  const room = await getDoc(db, 'rooms', roomId);
  if (!room) throw err('ERR_ROOM_NOT_FOUND');
  if (room.isDeleted) throw err('ERR_ROOM_DISBANDED');
  const me = await getDoc(db, 'room_members', memberId(roomId, ctx.openid));
  if (!me) throw err('ERR_NOT_MEMBER');
  if (room.qrFileID) return { data: { available: true, fileID: room.qrFileID }, rev: null };

  try {
    const res = await ctx.cloud.openapi.wxacode.getUnlimited({
      scene: room.code,
      page: 'pages/launch/launch',
      checkPath: false,
      envVersion: 'release',
      width: 280
    });
    if (!res || !res.buffer) throw new Error('empty wxacode');
    const upload = await ctx.cloud.uploadFile({
      cloudPath: `qrcodes/${room._id}.png`,
      fileContent: res.buffer
    });
    const fileID = upload.fileID;
    await db.collection('rooms').doc(roomId).update({ data: { qrFileID: fileID } });
    return { data: { available: true, fileID }, rev: null };
  } catch (e) {
    // 未发布 / 无 openapi 权限 / 游客 AppID：回退房号卡，不阻断邀请
    return { data: { available: false, reason: 'wxacode_unavailable' }, rev: null };
  }
}

module.exports = {
  'room.create': createRoom,
  'room.join': joinRoom,
  'room.get': getRoom,
  'room.heartbeat': heartbeat,
  'room.leave': leaveRoom,
  'room.exit': exitRoom,
  'room.mine': mineRooms,
  'room.dissolveRequest': dissolveRequest,
  'room.dissolveRespond': dissolveRespond,
  'room.renewRespond': renewRespond,
  'room.qrcode': roomQrcode
};
