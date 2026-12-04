/* app-api 网关：action 路由 + 幂等 + 限流 + 统一信封（开发文档 4.1/4.2）
 * 单个云函数承载 36 个 action，避免 30+ 冷启动面。
 */
'use strict';

const cloud = require('wx-server-sdk');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

const db = cloud.database();
const { AppError, isAppError, messageOf, err } = require('./lib/errors');
const { getDoc, fetchAll, withoutId } = require('./lib/db');
const { now } = require('./core/time');
const { NOTICE_VERSION, OP_LOG_TTL_MS } = require('./core/constants');
const { buildRoomView } = require('./lib/view');

const actions = Object.assign(
  {},
  require('./actions/auth'),
  require('./actions/room'),
  require('./actions/record'),
  require('./actions/batch'),
  require('./actions/revoke'),
  require('./actions/settle'),
  require('./actions/stats'),
  require('./actions/history')
);

const READ_ACTIONS = new Set([
  'session.login',
  'me.get',
  'room.get',
  'room.qrcode',
  'room.mine',
  'record.list',
  'batch.get',
  'settle.result',
  'stats.month',
  'stats.day',
  'history.detail',
  'history.poster',
  'history.share'
]);

const NO_NOTICE_ACTIONS = new Set(['session.login', 'notice.agree']);

const ROOM_ACTIONS = new Set([
  'room.join',
  'room.heartbeat',
  'room.leave',
  'room.exit',
  'room.dissolveRequest',
  'room.dissolveRespond',
  'room.renewRespond',
  'record.list',
  'record.pay',
  'record.chargeCreate',
  'record.chargeRespond',
  'record.chargeCancel',
  'record.unspecifiedSubmit',
  'record.unspecifiedWithdraw',
  'record.noWin',
  'batch.reconcile',
  'batch.reinput',
  'batch.get',
  'revoke.request',
  'revoke.respond',
  'revoke.cancel',
  'settle.request',
  'settle.respond'
]);

/** 消息占位符：{n}/{x}/{minutes}/{m} */
function formatMessage(code, detail) {
  let msg = messageOf(code, detail);
  if (detail) {
    msg = msg
      .replace(/\{n\}/g, detail.n !== undefined ? detail.n : '')
      .replace(/\{x\}/g, detail.x !== undefined ? detail.x : '')
      .replace(/\{m\}/g, detail.m !== undefined ? detail.m : '')
      .replace(/\{minutes\}/g, detail.minutes !== undefined ? detail.minutes : '');
  }
  return msg;
}

function hashPayload(action, payload) {
  const raw = JSON.stringify({ action, payload: payload || {} });
  // 轻量哈希（网关只需区分同 requestId 的不同入参，不做加密用途）
  let h = 5381;
  for (let i = 0; i < raw.length; i++) h = ((h << 5) + h + raw.charCodeAt(i)) | 0;
  return `${(h >>> 0).toString(36)}_${raw.length}`;
}

async function ensureUser(openid) {
  let user = await getDoc(db, 'users', openid);
  if (!user) {
    const ts = now();
    user = {
      _id: openid,
      openid,
      nickName: '微信用户',
      avatarFileID: null,
      noticeVersion: 0,
      disclaimerAgreedAt: null,
      createdAt: ts,
      updatedAt: ts,
      lastLoginAt: ts
    };
    await db.collection('users').doc(openid).set({ data: withoutId(user) });
  }
  return user;
}

/** 幂等：先抢占写日志，再回填；异常/崩溃可通过 pending 超时自救 */
async function claimRequest(openid, requestId, action, payloadHash) {
  const key = `${openid}_${requestId}`;
  const existing = await getDoc(db, 'op_logs', key);
  if (existing) {
    if (existing.payloadHash && existing.payloadHash !== payloadHash) throw err('ERR_IDEMPOTENT_MISMATCH');
    const age = now() - (existing.createdAt || 0);
    if (existing.result === 'ok') {
      return { key, replay: true, data: existing.response || null };
    }
    if (existing.result === 'error') {
      throw new AppError(existing.code || 'ERR_INTERNAL', existing.detail && existing.detail.detail);
    }
    if (age < 30000) return { key, replay: true, data: null, inFlight: true };
    await db.collection('op_logs').doc(key).update({
      data: { createdAt: now(), result: 'pending', payloadHash, response: null }
    });
    return { key, replay: false };
  }
  try {
    await db.collection('op_logs').add({
      data: {
        _id: key,
        openid,
        action,
        roomId: null,
        createdAt: now(),
        result: 'pending',
        code: null,
        payloadHash,
        detail: null,
        response: null,
        expireAt: now() + OP_LOG_TTL_MS
      }
    });
  } catch (e) {
    // 并发抢占：另一个请求已写入
    const again = await getDoc(db, 'op_logs', key);
    if (again && again.result === 'ok') return { key, replay: true, data: again.response || null };
    if (again && again.payloadHash && again.payloadHash !== payloadHash) throw err('ERR_IDEMPOTENT_MISMATCH');
    return { key, replay: true, data: null, inFlight: true };
  }
  return { key, replay: false };
}

async function finishRequest(key, patch) {
  try {
    await db.collection('op_logs').doc(key).update({ data: patch });
  } catch (e) {
    // 日志失败不影响主流程
  }
}

/** 在限流前先查幂等回放：重试/回放不应被限流拦截（CR-21） */
async function peekRequest(openid, requestId, payloadHash) {
  const key = `${openid}_${requestId}`;
  const existing = await getDoc(db, 'op_logs', key);
  if (!existing) return null;
  if (existing.payloadHash && existing.payloadHash !== payloadHash) throw err('ERR_IDEMPOTENT_MISMATCH');
  if (existing.result === 'ok') return { replay: true, data: existing.response || null };
  if (existing.result === 'error') {
    throw new AppError(existing.code || 'ERR_INTERNAL', existing.detail && existing.detail.detail);
  }
  const age = now() - (existing.createdAt || 0);
  if (age < 30000) return { replay: true, inFlight: true };
  return null;
}

/** 限流：按 op_logs 分钟窗口计数（8.4） */
async function rateLimit(openid, action) {
  const since = now() - 60000;
  const total = await db.collection('op_logs').where({ openid, createdAt: db.command.gt(since) }).count();
  const totalCount = (total && total.total) || 0;
  if (totalCount > 120) throw err('ERR_RATE_LIMITED');
  if (action === 'room.create') {
    const c = await db.collection('op_logs').where({ openid, action, createdAt: db.command.gt(since) }).count();
    if (((c && c.total) || 0) >= 10) throw err('ERR_RATE_LIMITED');
  }
  if (action.indexOf('record.') === 0) {
    const c = await db.collection('op_logs').where({ openid, action, createdAt: db.command.gt(since) }).count();
    if (((c && c.total) || 0) >= 60) throw err('ERR_RATE_LIMITED');
  }
}

/** 写操作成功后附带最新的按钮权限（6.7） */
async function attachPermissions(openid, action, payload, data) {
  if (!ROOM_ACTIONS.has(action) || action === 'room.get') return null;
  const roomId = (data && data.roomId) || (payload && payload.roomId);
  if (!roomId) return null;
  const room = await getDoc(db, 'rooms', roomId);
  if (!room || room.isDeleted) return null;
  try {
    const view = await buildRoomView(db, room, openid, { recordLimit: 1 });
    return view.permissions;
  } catch (e) {
    return null;
  }
}

exports.main = async (event) => {
  const startedAt = now();
  const action = event && event.action;
  const requestId = event && event.requestId;
  const payload = Object.assign({}, (event && event.payload) || {});
  // 兼容开发文档 §4.1 的顶层 roomId 写法（实际以 payload 为准）
  if (event && event.roomId && payload.roomId === undefined) payload.roomId = event.roomId;
  const openid = (cloud.getWXContext() && cloud.getWXContext().OPENID) || '';
  const serverTime = () => now();

  const fail = (code, detail) => ({
    ok: false,
    code,
    msg: formatMessage(code, detail),
    serverTime: serverTime(),
    detail: detail || null
  });

  if (!openid) return fail('ERR_NO_AUTH');
  if (typeof action !== 'string' || !actions[action]) return fail('ERR_UNKNOWN_ACTION');
  if (typeof requestId !== 'string' || requestId.length < 8 || requestId.length > 80) {
    return fail('ERR_INVALID_PARAM', { reason: 'requestId' });
  }
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
    return fail('ERR_INVALID_PARAM', { reason: 'payload' });
  }

  const isWrite = !READ_ACTIONS.has(action);
  let claim = null;
  let user = null;

  try {
    user = await ensureUser(openid);

    if (isWrite) {
      const payloadHash = hashPayload(action, payload);
      const peek = await peekRequest(openid, requestId, payloadHash);
      if (peek) {
        if (peek.inFlight) return fail('ERR_RATE_LIMITED', { reason: 'in_flight' });
        if (peek.data) return { ok: true, data: peek.data, serverTime: serverTime(), rev: null, replayed: true };
        return fail('ERR_INTERNAL', { reason: 'replay_missing' });
      }
      await rateLimit(openid, action);
      claim = await claimRequest(openid, requestId, action, payloadHash);
      if (claim.replay) {
        if (claim.inFlight) return fail('ERR_RATE_LIMITED', { reason: 'in_flight' });
        if (claim.data) return { ok: true, data: claim.data, serverTime: serverTime(), rev: null, replayed: true };
        return fail('ERR_INTERNAL', { reason: 'replay_missing' });
      }
    }

    // 未同意须知：除登录/同意外禁止写（D-17）
    if (isWrite && !NO_NOTICE_ACTIONS.has(action)) {
      if (!user.disclaimerAgreedAt || (user.noticeVersion || 0) < NOTICE_VERSION) {
        throw err('ERR_NOTICE_OUTDATED');
      }
    }

    const ctx = {
      openid,
      db,
      cloud,
      now,
      requestId,
      action,
      event,
      user
    };

    const result = await actions[action](ctx, payload);
    const data = result && result.data !== undefined ? result.data : result;
    const rev = result && result.rev !== undefined ? result.rev : null;
    const permissions = result && result.permissions ? result.permissions : await attachPermissions(openid, action, payload, data);

    if (isWrite && claim) {
      await finishRequest(claim.key, {
        result: 'ok',
        code: null,
        roomId: (data && data.roomId) || payload.roomId || null,
        response: data === undefined ? null : data,
        detail: { ms: now() - startedAt }
      });
    }

    const envelope = { ok: true, data, serverTime: serverTime(), rev };
    if (permissions) envelope.permissions = permissions;
    return envelope;
  } catch (e) {
    const code = isAppError(e) ? e.code : 'ERR_INTERNAL';
    const detail = (isAppError(e) && e.detail) || null;
    if (isWrite && claim && !claim.replay) {
      await finishRequest(claim.key, { result: 'error', code, detail: { detail } });
    }
    if (!isAppError(e)) {
      console.error('[app-api] unhandled', action, e && e.stack ? e.stack : e);
    }
    return fail(code, detail);
  }
};
