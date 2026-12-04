/* AUTO-GENERATED from packages/cloud-lib/db.js — DO NOT EDIT */
/* 数据访问封装：事务、分页、ID（供 app-api 与 job-timer 共用）
 * 生产：微信云开发数据库；测试：内存适配器（同一接口）
 */
'use strict';

const { err } = require('./errors');

/** 判断是否为云开发写冲突异常 */
function isWriteConflict(e) {
  if (!e) return false;
  const msg = String(e.errMsg || e.message || '');
  return e.errCode === -502001 || /conflict|WriteConflict|TransactionConflict/i.test(msg);
}

function isDuplicateKey(e) {
  if (!e) return false;
  const msg = String(e.errMsg || e.message || '');
  return e.errCode === -502002 || /duplicate key|E11000|already exists/i.test(msg);
}

function isDocNotFound(e) {
  const msg = String((e && (e.errMsg || e.message)) || '');
  return (e && e.errCode === -1) || /does not exist|cannot find|not found|-1/.test(msg);
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * 房间事务：必读 rooms（形成冲突点），fn 内不要自己写 rev
 * 事务结束统一 rev+1、lastActivityAt
 */
async function withRoomTx(db, roomId, fn, opts) {
  const o = opts || {};
  const retries = o.retries || 3;
  const touch = o.touch !== false;
  for (let i = 0; i < retries; i++) {
    try {
      return await db.runTransaction(async (tx) => {
        let snap;
        try {
          snap = await tx.collection('rooms').doc(roomId).get();
        } catch (e) {
          throw err('ERR_ROOM_NOT_FOUND');
        }
        const room = snap && snap.data;
        if (!room) throw err('ERR_ROOM_NOT_FOUND');
        if (room.isDeleted) throw err('ERR_ROOM_DISBANDED');
        const out = await fn(tx, room);

        if (touch) {
          await tx.collection('rooms').doc(roomId).update({
            data: { rev: db.command.inc(1), lastActivityAt: o.now ? o.now() : Date.now() }
          });
        }
        return out;
      });
    } catch (e) {
      if (isWriteConflict(e) && i < retries - 1) {
        await sleep(30 + Math.random() * 70);
        continue;
      }
      throw e;
    }
  }
  throw err('ERR_INTERNAL', { reason: 'tx_retries_exhausted' });
}

/** doc.get 不存在时返回 null */
async function getDoc(db, collection, id) {
  try {
    const snap = await db.collection(collection).doc(id).get();
    return (snap && snap.data) || null;
  } catch (e) {
    if (isDocNotFound(e)) return null;
    throw e;
  }
}

/** 分页读取全部（生产环境单次 20 条上限，按 100 分页） */
async function fetchAll(queryFactory, opts) {
  const o = opts || {};
  const pageSize = o.pageSize || 100;
  const maxPages = o.maxPages || 25;
  let out = [];
  for (let page = 0; page < maxPages; page++) {
    const res = await queryFactory().skip(page * pageSize).limit(pageSize).get();
    const list = (res && res.data) || [];
    out = out.concat(list);
    if (list.length < pageSize) break;
  }
  return out;
}

/** 房间成员（全部，含离场） */
async function listMembers(db, roomId) {
  const res = await db.collection('room_members').where({ roomId }).limit(100).get();
  return (res && res.data) || [];
}

async function listPresence(db, roomId) {
  const res = await db.collection('room_presence').where({ roomId }).limit(100).get();
  return (res && res.data) || [];
}

/** 最近记录（seq 降序） */
async function listRecords(db, roomId, limit) {
  const res = await db
    .collection('records')
    .where({ roomId })
    .orderBy('seq', 'desc')
    .limit(limit || 50)
    .get();
  return (res && res.data) || [];
}

async function listBatches(db, roomId, limit) {
  const res = await db.collection('batches').where({ roomId }).limit(limit || 100).get();
  const list = (res && res.data) || [];
  // 按创建时间倒序，避免只取到最早批次（CR-14）
  return list.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
}

/** ID：前缀 + 时间序 base36 + 随机 */
function newId(prefix) {
  const t = Date.now().toString(36);
  const r = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${t}${r}`;
}

function memberId(roomId, openid) {
  return `${roomId}_${openid}`;
}

/** 房间内成员文档 */
async function getMember(db, roomId, openid) {
  return getDoc(db, 'room_members', memberId(roomId, openid));
}

/** 事务内取成员 */
async function txMember(tx, roomId, openid) {
  try {
    const snap = await tx.collection('room_members').doc(memberId(roomId, openid)).get();
    return (snap && snap.data) || null;
  } catch (e) {
    if (isDocNotFound(e)) return null;
    throw e;
  }
}

/** 去掉 _id：doc(id).set 的 data 不能带 _id（微信云数据库 -501007） */
function withoutId(doc) {
  if (!doc || typeof doc !== 'object') return doc;
  const data = Object.assign({}, doc);
  delete data._id;
  return data;
}

module.exports = {
  isWriteConflict,
  isDuplicateKey,
  isDocNotFound,
  sleep,
  withRoomTx,
  getDoc,
  fetchAll,
  listMembers,
  listPresence,
  listRecords,
  listBatches,
  newId,
  memberId,
  getMember,
  txMember,
  withoutId
};
