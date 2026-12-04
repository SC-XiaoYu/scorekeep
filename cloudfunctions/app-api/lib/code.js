/* AUTO-GENERATED from packages/cloud-lib/code.js — DO NOT EDIT */
/* 6 位房间号分配：靠 _id 原子插入防撞号（开发文档 4.7.1） */
'use strict';

const { err } = require('./errors');
const { isDuplicateKey } = require('./db');
const { TOMBSTONE_MS } = require('../core/constants');

async function allocCode(tx, roomId, now) {
  for (let i = 0; i < 8; i++) {
    const code = String(Math.floor(100000 + Math.random() * 900000));
    try {
      await tx.collection('room_codes').add({
        data: { _id: code, roomId, state: 'occupied', createdAt: now, releasedAt: null }
      });
      return code;
    } catch (e) {
      if (!isDuplicateKey(e)) throw e;
      // 已释放且超过 30 天的房号允许复用（D-07）
      try {
        const cur = await tx.collection('room_codes').doc(code).get();
        const row = cur && cur.data;
        if (row && row.state === 'released' && row.releasedAt && now - row.releasedAt > TOMBSTONE_MS) {
          await tx.collection('room_codes').doc(code).update({
            data: { roomId, state: 'occupied', createdAt: now, releasedAt: null }
          });
          return code;
        }
      } catch (e2) {
        // 读取失败则继续尝试新号
      }
    }
  }
  throw err('ERR_INTERNAL', { reason: 'code_alloc_failed' });
}

/** 释放房号（解散时；30 天墓碑期内由 tombstone 阻断复用提示） */
async function releaseCode(db, code, now) {
  if (!code) return;
  try {
    await db.collection('room_codes').doc(code).update({
      data: { state: 'released', releasedAt: now }
    });
  } catch (e) {
    // 房号表异常不阻断解散主流程
  }
}

module.exports = { allocCode, releaseCode };
