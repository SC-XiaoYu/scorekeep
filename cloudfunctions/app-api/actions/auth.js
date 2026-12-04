/* 会话域：session.login / notice.agree / user.updateProfile / me.get（开发文档 4.6） */
'use strict';

const C = require('../core/constants');
const time = require('../core/time');
const validate = require('../core/validate');
const { err } = require('../lib/errors');
const { getDoc, fetchAll, memberId, withoutId } = require('../lib/db');

const { NOTICE_VERSION } = C;

function userView(user) {
  return {
    openid: user.openid,
    nickName: user.nickName,
    avatarFileID: user.avatarFileID || null
  };
}

async function sessionLogin(ctx) {
  const now = ctx.now();
  const db = ctx.db;
  let user = await getDoc(db, 'users', ctx.openid);
  if (!user) {
    user = {
      _id: ctx.openid,
      openid: ctx.openid,
      nickName: '微信用户',
      avatarFileID: null,
      noticeVersion: 0,
      disclaimerAgreedAt: null,
      createdAt: now,
      updatedAt: now,
      lastLoginAt: now
    };
    await db.collection('users').doc(ctx.openid).set({ data: withoutId(user) });
  } else {
    user.lastLoginAt = now;
    await db.collection('users').doc(ctx.openid).update({ data: { lastLoginAt: now } });
  }
  ctx.user = user;
  const noticeRequired = !user.disclaimerAgreedAt || (user.noticeVersion || 0) < NOTICE_VERSION;
  return {
    data: {
      user: userView(user),
      noticeRequired,
      noticeVersion: user.noticeVersion || 0,
      currentNoticeVersion: NOTICE_VERSION
    },
    rev: null
  };
}

async function noticeAgree(ctx, payload) {
  if (!payload || Number(payload.version) !== NOTICE_VERSION) throw err('ERR_INVALID_PARAM');
  const now = ctx.now();
  await ctx.db.collection('users').doc(ctx.openid).update({
    data: { noticeVersion: NOTICE_VERSION, disclaimerAgreedAt: now, updatedAt: now }
  });
  if (ctx.user) {
    ctx.user.noticeVersion = NOTICE_VERSION;
    ctx.user.disclaimerAgreedAt = now;
  }
  return { data: { ok: true }, rev: null };
}

/** 昵称内容安全：优先微信接口，不可用时本地词表降级（8.6） */
async function checkNickContent(ctx, nickName) {
  const localError = validate.nickNameError(nickName);
  if (localError) throw err(localError);
  if (validate.containsSensitive(nickName)) throw err('ERR_PROFILE_NICK_INVALID');
  try {
    if (ctx.cloud && ctx.cloud.openapi && ctx.cloud.openapi.security) {
      const res = await ctx.cloud.openapi.security.msgSecCheck({
        content: nickName,
        version: 2,
        scene: 1,
        openid: ctx.openid
      });
      if (res && res.result && res.result.suggest === 'risky') throw err('ERR_PROFILE_NICK_INVALID');
    }
  } catch (e) {
    if (e && e.code === 'ERR_PROFILE_NICK_INVALID') throw e;
    // 接口未开通 / 调用失败：降级本地词表，不阻断保存
  }
  return true;
}

async function updateProfile(ctx, payload) {
  const now = ctx.now();
  const patch = { updatedAt: now };
  let nickName = null;
  if (payload && payload.nickName !== undefined) {
    nickName = validate.normalizeNickName(payload.nickName);
    await checkNickContent(ctx, nickName);
    patch.nickName = nickName;
  }
  if (payload && payload.avatarFileID !== undefined) {
    const fileId = payload.avatarFileID;
    if (fileId === null || fileId === '') {
      patch.avatarFileID = null;
    } else if (typeof fileId !== 'string' || fileId.indexOf('cloud://') !== 0) {
      throw err('ERR_INVALID_PARAM');
    } else {
      patch.avatarFileID = fileId;
    }
  }
  await ctx.db.collection('users').doc(ctx.openid).update({ data: patch });
  const user = await getDoc(ctx.db, 'users', ctx.openid);

  // 广播到未解散房间（最多 10 个，避免超时；历史快照不变）
  const memberships = await fetchAll(
    () => ctx.db.collection('room_members').where({ openid: ctx.openid }),
    { pageSize: 50, maxPages: 2 }
  );
  let updated = 0;
  for (const m of memberships) {
    if (updated >= 10) break;
    const room = await getDoc(ctx.db, 'rooms', m.roomId);
    if (!room || room.isDeleted) continue;
    const data = { updatedAt: now };
    if (patch.nickName !== undefined) data.nickName = patch.nickName;
    if (patch.avatarFileID !== undefined) data.avatarFileID = patch.avatarFileID;
    await ctx.db.collection('room_members').doc(memberId(m.roomId, ctx.openid)).update({ data });
    updated += 1;
  }
  return { data: { user: userView(user) }, rev: null };
}

async function meGet(ctx) {
  const user = (await getDoc(ctx.db, 'users', ctx.openid)) || ctx.user;
  const memberships = await fetchAll(
    () => ctx.db.collection('room_members').where({ openid: ctx.openid }),
    { pageSize: 50, maxPages: 2 }
  );
  let roomCount = 0;
  if (memberships.length) {
    const ids = memberships.map((m) => m.roomId);
    for (let i = 0; i < ids.length; i += 20) {
      const chunk = ids.slice(i, i + 20);
      const res = await ctx.db
        .collection('rooms')
        .where({ _id: ctx.db.command.in(chunk), isDeleted: false })
        .get();
      roomCount += ((res && res.data) || []).length;
    }
  }
  const month = time.currentMonth(ctx.now());
  const range = time.monthRange(month);
  const summaries = await fetchAll(
    () =>
      ctx.db
        .collection('daily_summaries')
        .where({
          openid: ctx.openid,
          date: ctx.db.command.gte(range.start).and(ctx.db.command.lte(range.end))
        }),
    { pageSize: 100, maxPages: 2 }
  );
  const monthScore = summaries.reduce((s, x) => s + (x.netScore || 0), 0);
  return {
    data: {
      user: userView(user),
      roomCount,
      statsSummary: { month, monthScore, monthRooms: summaries.length }
    },
    rev: null
  };
}

module.exports = {
  'session.login': sessionLogin,
  'notice.agree': noticeAgree,
  'user.updateProfile': updateProfile,
  'me.get': meGet
};
