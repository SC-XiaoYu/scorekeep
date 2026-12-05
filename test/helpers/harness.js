/* 集成测试工装：内存 DB + 直接调用 action（绕过网关的 wx-server-sdk 依赖） */
'use strict';

// 测试环境提供分享密钥，避免 fail-open 逻辑导致 token 为空
process.env.SHARE_SECRET = process.env.SHARE_SECRET || 'test-share-secret-0123456789abcdef';

const { MemDB } = require('./memdb');
const cloudTime = require('../../cloudfunctions/app-api/core/time');
const { NOTICE_VERSION } = require('../../cloudfunctions/app-api/core/constants');

const ACTIONS = Object.assign(
  {},
  require('../../cloudfunctions/app-api/actions/auth'),
  require('../../cloudfunctions/app-api/actions/room'),
  require('../../cloudfunctions/app-api/actions/record'),
  require('../../cloudfunctions/app-api/actions/batch'),
  require('../../cloudfunctions/app-api/actions/revoke'),
  require('../../cloudfunctions/app-api/actions/settle'),
  require('../../cloudfunctions/app-api/actions/stats'),
  require('../../cloudfunctions/app-api/actions/history')
);

const DEFAULT_TS = Date.parse('2026-12-04T12:00:00+08:00');

function createHarness(opts) {
  const o = opts || {};
  const db = new MemDB({ strictSetId: true });
  let clock = o.startAt || DEFAULT_TS;
  cloudTime.setClock(() => clock);
  const now = () => clock;

  async function getUser(openid) {
    try {
      return (await db.collection('users').doc(openid).get()).data;
    } catch (e) {
      return null;
    }
  }

  async function ensureUser(openid) {
    let user = await getUser(openid);
    if (!user) {
      const ts = now();
      user = {
        _id: openid,
        openid,
        nickName: o.nickNameOf ? o.nickNameOf(openid) : `用户${openid}`,
        avatarFileID: null,
        noticeVersion: NOTICE_VERSION, // 工装默认「已同意当前有效版本」，避免版本提升后语义漂移
        disclaimerAgreedAt: ts,
        createdAt: ts,
        updatedAt: ts,
        lastLoginAt: ts
      };
      const seed = Object.assign({}, user);
      delete seed._id;
      await db.collection('users').doc(openid).set({ data: seed });
    }
    return user;
  }

  const h = {
    db,
    now,
    setNow(ms) {
      clock = ms;
    },
    advance(ms) {
      clock += ms;
    },
    async act(openid, action, payload) {
      if (!ACTIONS[action]) throw new Error(`unknown action: ${action}`);
      const user = await ensureUser(openid);
      const ctx = {
        openid,
        db,
        cloud: {},
        now,
        requestId: `req_${openid}_${action}`,
        action,
        event: { action, payload: payload || {} },
        user
      };
      const res = await ACTIONS[action](ctx, payload || {});
      return res && res.data !== undefined ? res.data : res;
    },
    async room(roomId) {
      return (await db.collection('rooms').doc(roomId).get()).data;
    },
    async members(roomId) {
      return (await db.collection('room_members').where({ roomId }).get()).data;
    },
    async sum(roomId) {
      const members = await h.members(roomId);
      return members.reduce((s, m) => s + (m.netScore || 0), 0);
    },
    async netScores(roomId) {
      const members = await h.members(roomId);
      const out = {};
      for (const m of members) out[m.openid] = m.netScore || 0;
      return out;
    },
    async records(roomId) {
      return (await db.collection('records').where({ roomId }).orderBy('seq', 'desc').get()).data;
    },
    async batches(roomId) {
      return (await db.collection('batches').where({ roomId }).get()).data;
    },
    async snapshot(settlementId) {
      return (await db.collection('history_snapshots').doc(settlementId).get()).data;
    },
    async summaries(date) {
      return (await db.collection('daily_summaries').where({ date }).get()).data;
    },
    /** 建一个 3 人房（A 房主）并返回 roomId */
    async threePlayerRoom(extra) {
      const room = await h.act('A', 'room.create', Object.assign({ settleMode: 'score' }, extra || {}));
      await h.act('B', 'room.join', { code: room.code });
      await h.act('C', 'room.join', { code: room.code });
      return room;
    }
  };
  return h;
}

module.exports = { createHarness, ACTIONS, DEFAULT_TS };
