/* AUTO-GENERATED from packages/cloud-lib/snapshot.js — DO NOT EDIT */
/* 结算落库：三段式（加锁 → 写快照与汇总 → 定稿）开发文档 5.5.2
 * 另含分享 token（HMAC-SHA256）与报表脱敏数据。
 */
'use strict';

const crypto = require('crypto');
const C = require('../core/constants');
const money = require('../core/money');
const { now: clockNow, shanghaiDate } = require('../core/time');
const { err } = require('./errors');
const { withRoomTx, getDoc, fetchAll, memberId, withoutId } = require('./db');
const { emptyPending } = require('./pending');
const guard = require('./guard');
const { sumScores } = require('../core/score');
const label = require('../core/label');
const { assertNoPendingRecords } = require('./invariants');

const { ROOM_STATUS, RECORD_STATUS, SETTLE_MODE } = C;

// 历史快照分块落库（CR-12）：摘要文档只存元数据，逐笔明细进 history_chunks，
// 避免 5000 笔记录撑爆单文档 1MB 上限导致结算卡在 snapshotting（J-15 反复失败）。
const SNAPSHOT_SCHEMA_VERSION = 2;
const SNAPSHOT_RECORD_CHUNK = 200;
const SNAPSHOT_BATCH_CHUNK = 20;
const SNAPSHOT_CHUNK_COLLECTION = 'history_chunks';

/**
 * 参与者行（settlement.result.players / 快照 participants）。
 * 毛收入/毛支出（incomeScore/expenseScore，单位「积分分」）必须由调用方按**全量** records+batches
 * 计算后传入：客户端只有 50 条记录窗口，>50 笔时靠记录窗口推导会算少（T60 回归）——
 * 所以后端在结算落库时写死这两个字段，`settle.result` 透传，客户端优先读取。
 * @param {Array} members
 * @param {string} mode SETTLE_MODE.MONEY | SCORE
 * @param {number|null} unitPriceCents
 * @param {Object<string,{income:number,expense:number}>} [flows] label.flowsByOpenid 的结果
 */
function buildPlayers(members, mode, unitPriceCents, flows) {
  const flowMap = flows || {};
  return (members || [])
    .map((m) => {
      const flow = flowMap[m.openid] || {};
      return {
        openid: m.openid,
        nickName: m.nickName,
        avatarFileID: m.avatarFileID || null,
        netScore: m.netScore || 0,
        incomeScore: Number(flow.income) || 0,
        expenseScore: Number(flow.expense) || 0,
        left: m.state === 'left',
        amountCents: mode === SETTLE_MODE.MONEY ? money.amountCents(m.netScore || 0, unitPriceCents) : null
      };
    })
    .sort((a, b) => b.netScore - a.netScore);
}

function mvpOf(players) {
  if (!players.length) return [];
  const max = players.reduce((m, p) => Math.max(m, p.netScore), -Infinity);
  if (max <= 0) return [];
  return players.filter((p) => p.netScore === max).map((p) => p.openid);
}

/**
 * 结算结果（settlement.result）：players 里每人带 incomeScore/expenseScore（由 buildPlayers 按全量口径写入），
 * totals 仍是净分换算的应收/应付合计（正负各自求和，不可再相加）。客户端读 result.players 的收支，
 * 不再回落到 50 条记录窗口（T60）。
 */
function buildResult(players, mode, unitPriceCents) {
  const totals =
    mode === SETTLE_MODE.MONEY
      ? money.totalsOf(players, unitPriceCents)
      : { creditCents: 0, debitCents: 0 };
  const scoreSum = players.reduce((s, p) => s + p.netScore, 0);
  return {
    players,
    totalScore: scoreSum,
    mvpOpenids: mvpOf(players),
    unitPriceCents: mode === SETTLE_MODE.MONEY ? unitPriceCents : null,
    totals
  };
}

function compactRecords(records) {
  return (records || []).map((r) => ({
    id: r._id,
    type: r.type,
    status: r.status,
    amount: r.amount,
    from: r.fromOpenid || null,
    to: r.toOpenid || null,
    direction: r.direction || null,
    creator: r.creatorOpenid || null,
    batchId: r.batchId || null,
    seq: r.seq,
    at: r.createdAt || null
  }));
}

function compactBatches(batches) {
  return (batches || []).map((b) => ({
    batchId: b._id,
    status: b.status,
    createdAt: b.createdAt,
    closeTrigger: b.closeTrigger || null,
    creditTotal: b.creditTotal || 0,
    debitTotal: b.debitTotal || 0,
    entries: b.entries || [],
    matchings: b.matchings || [],
    noWinOpenids: b.noWinOpenids || []
  }));
}

/** 分块 _id：settlementId + 种类缩写 + 3 位序号（幂等键 = settlementId + chunkIndex） */
function chunkDocId(settlementId, kind, index) {
  const tag = kind === 'records' ? 'r' : 'b';
  return `${settlementId}_${tag}${String(index).padStart(3, '0')}`;
}

function splitChunks(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/**
 * 写快照分块（集合 history_chunks）：
 * 同一 settlementId 重跑时 set 覆盖旧块（幂等），并清理上一次遗留的高序号块。
 * @returns {{records:number,batches:number}} 各自块数
 */
async function writeSnapshotChunks(db, opts) {
  const { settlementId, roomId, records, batches, expireAt } = opts || {};
  if (!settlementId) throw err('ERR_INVALID_PARAM', { reason: 'settlementId' });
  const counts = { records: 0, batches: 0 };
  const createdAt = clockNow();
  const groups = [
    { kind: 'records', list: records || [], size: SNAPSHOT_RECORD_CHUNK },
    { kind: 'batches', list: batches || [], size: SNAPSHOT_BATCH_CHUNK }
  ];
  for (const g of groups) {
    const chunks = splitChunks(g.list, g.size);
    for (let i = 0; i < chunks.length; i++) {
      await db
        .collection(SNAPSHOT_CHUNK_COLLECTION)
        .doc(chunkDocId(settlementId, g.kind, i))
        .set({
          data: withoutId({
            roomId,
            settlementId,
            chunkIndex: i,
            kind: g.kind,
            items: chunks[i],
            itemCount: chunks[i].length,
            expireAt,
            createdAt
          })
        });
    }
    counts[g.kind] = chunks.length;
    // 高序号残留：上次明细更多、本次变少时不能留脏块。
    // 必须带 kind 过滤：records/batches 块数不同，只按 chunkIndex 过滤会误删另一类块。
    const stale = await db
      .collection(SNAPSHOT_CHUNK_COLLECTION)
      .where({ settlementId, kind: g.kind, chunkIndex: db.command.gte(chunks.length) })
      .limit(100)
      .get();
    for (const d of (stale && stale.data) || []) {
      try {
        await db.collection(SNAPSHOT_CHUNK_COLLECTION).doc(d._id).remove();
      } catch (e) {
        // 单条失败留给下次任务幂等重试
      }
    }
  }
  return counts;
}

/** 读一类分块并按 chunkIndex 拼回数组；块缺失/条数不符时抛错（由调用方降级） */
async function readSnapshotChunks(db, snapshot, kind) {
  const settlementId = snapshot.settlementId || snapshot._id;
  const declared = snapshot.chunkCount && typeof snapshot.chunkCount === 'object' ? snapshot.chunkCount[kind] : undefined;
  const declaredCount = typeof declared === 'number' ? declared : -1;
  const expected = kind === 'records' ? snapshot.recordsCount : snapshot.batchCount;
  const expectedCount = typeof expected === 'number' ? expected : -1;

  const rows = await fetchAll(
    () => db.collection(SNAPSHOT_CHUNK_COLLECTION).where({ settlementId, kind }).orderBy('chunkIndex', 'asc'),
    { pageSize: 100, maxPages: 2 }
  );
  if (declaredCount >= 0 && rows.length !== declaredCount) {
    throw err('ERR_STATE_DRIFT', { reason: 'snapshot_chunk_count', kind, got: rows.length, want: declaredCount });
  }
  const items = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (row.chunkIndex !== i) {
      throw err('ERR_STATE_DRIFT', { reason: 'snapshot_chunk_gap', kind, index: i, got: row.chunkIndex });
    }
    if (!Array.isArray(row.items)) {
      throw err('ERR_STATE_DRIFT', { reason: 'snapshot_chunk_items', kind, index: i });
    }
    for (const it of row.items) items.push(it);
  }
  if (expectedCount >= 0 && items.length !== expectedCount) {
    throw err('ERR_STATE_DRIFT', { reason: 'snapshot_chunk_items_count', kind, got: items.length, want: expectedCount });
  }
  return items;
}

/**
 * 读端：把快照拼成 { records, batches }
 * - v2（分块）：从 history_chunks 读取，校验块数与条数；异常时 ok=false 由调用方降级，绝不抛 500
 * - v1（旧格式）：摘要文档内联数组，原路径可读
 */
async function loadSnapshotDetail(db, snapshot) {
  const cc = snapshot.chunkCount && typeof snapshot.chunkCount === 'object' ? snapshot.chunkCount : null;
  const hasChunks = !!cc && ((Number(cc.records) || 0) > 0 || (Number(cc.batches) || 0) > 0);
  const chunked = Number(snapshot.schemaVersion) >= SNAPSHOT_SCHEMA_VERSION || (!Array.isArray(snapshot.records) && hasChunks);
  if (!chunked) {
    return { ok: true, records: snapshot.records || [], batches: snapshot.batches || [] };
  }
  try {
    const records = await readSnapshotChunks(db, snapshot, 'records');
    const batches = await readSnapshotChunks(db, snapshot, 'batches');
    return { ok: true, records, batches };
  } catch (e) {
    return { ok: false, records: [], batches: [], error: e };
  }
}

/**
 * 结算三段式落库；幂等（同一 settlementId 可重放）
 * @returns {object|null} result
 */
async function completeSettlement(db, roomId, settlementId) {
  let settlement = await getDoc(db, 'settlements', settlementId);
  if (!settlement) throw err('ERR_STATE_DRIFT', { reason: 'settlement_missing' });
  if (settlement.status === 'passed') return settlement.result;

  const mode = settlement.settleMode;
  const price = mode === SETTLE_MODE.MONEY ? settlement.unitPriceCents : null;

  // ① 加锁：固化结算参数，阻止新写入（房间仍显示「结算中」）
  let alreadyPassed = false;
  await withRoomTx(db, roomId, async (tx, room) => {
    const snap = await tx.collection('settlements').doc(settlementId).get();
    const st = snap.data;
    if (!st || st.roomId !== roomId) throw err('ERR_STATE_DRIFT', { reason: 'settlement_room_mismatch' });
    if (st.status === 'passed') {
      alreadyPassed = true;
      return;
    }
    // 过期/被拒/已撤销的结算不允许再被定稿（审查报告 P0-4）
    if (st.status !== 'pending' && st.status !== 'snapshotting') {
      throw err('ERR_STATE_DRIFT', { reason: 'settlement_not_settleable', status: st.status });
    }
    if (room.status !== ROOM_STATUS.SETTLING) throw err('ERR_ROOM_LOCKED');
    await tx.collection('settlements').doc(settlementId).update({
      data: { status: 'snapshotting', snapshotAt: clockNow() }
    });
  });
  if (alreadyPassed) {
    const passed = await getDoc(db, 'settlements', settlementId);
    return passed ? passed.result : null;
  }

  // ② 写快照 + 每日汇总（可分块，幂等）
  const members = await (async () => {
    const res = await db.collection('room_members').where({ roomId }).limit(100).get();
    return (res && res.data) || [];
  })();
  const records = await fetchAll(() => db.collection('records').where({ roomId }), { pageSize: 200, maxPages: 25 });
  const batches = await (async () => {
    const res = await db.collection('batches').where({ roomId }).limit(100).get();
    return (res && res.data) || [];
  })();

  const players = buildPlayers(members, mode, price, label.flowsByOpenid(records, batches));
  const result = buildResult(players, mode, price);
  const settledAt = clockNow();
  const date = shanghaiDate(settledAt);
  const roomCode = settlement.roomCode || (await getDoc(db, 'rooms', roomId)).code;
  const expireAt = settledAt + C.HISTORY_TTL_MS;

  const compactedRecords = compactRecords(records);
  const compactedBatches = compactBatches(batches);

  // ②-a 先写全部分块，再写摘要：摘要是读端提交点，避免读到「有摘要无块」
  const chunkCount = await writeSnapshotChunks(db, {
    settlementId,
    roomId,
    records: compactedRecords,
    batches: compactedBatches,
    expireAt
  }).catch((e) => {
    // 分块写失败必须抛出：此刻摘要未写，结算停在 snapshotting 由 J-15 重跑（幂等）
    console.error('[snapshot] history_chunks write failed', settlementId, (e && (e.errMsg || e.message)) || e);
    throw err('ERR_INTERNAL', {
      reason: 'snapshot_chunks_write',
      settlementId,
      cause: (e && (e.errMsg || e.message)) || String(e)
    });
  });

  // ②-b 摘要（不含明细数组，仅元数据 + 计数）
  const snapshot = {
    roomId,
    roomCode,
    settlementId,
    settledAt,
    settleMode: mode,
    unitPriceCents: price,
    participants: players,
    mvpOpenids: result.mvpOpenids,
    totals: {
      creditCents: result.totals.creditCents,
      debitCents: result.totals.debitCents,
      scoreSum: result.totalScore
    },
    schemaVersion: SNAPSHOT_SCHEMA_VERSION,
    recordsCount: compactedRecords.length,
    batchCount: compactedBatches.length,
    chunkCount,
    expireAt,
    createdAt: clockNow()
  };
  await db.collection('history_snapshots').doc(settlementId).set({ data: withoutId(snapshot) });

  // 每日汇总：每位参与者一条，长期保留（PRD 4.13.1）
  await Promise.all(
    players.map((p) =>
      db
        .collection('daily_summaries')
        .doc(`${date}_${p.openid}_${roomId}`)
        .set({
          data: {
            openid: p.openid,
            date,
            roomId,
            roomCode: snapshot.roomCode,
            settlementId,
            settledAt,
            netScore: p.netScore,
            playerCount: players.length,
            settleMode: mode,
            unitPriceCents: price
          }
        })
        .catch((e) => {
          // 日历是派生数据，写失败不回滚结算（旧索引/瞬时故障不应卡死房间）
          console.error('[snapshot] daily_summaries failed', roomId, p.openid, e && (e.errMsg || e.message));
        })
    )
  );

  // 定稿前不变量：Σ净分=0、无 pending 记录、换算应收=应付（I-1/I-4/I-6）
  const scoreSum = sumScores(members);
  if (scoreSum !== 0) throw err('ERR_INVARIANT_BROKEN', { sum: scoreSum, stage: 'settle_before_finalize' });
  await assertNoPendingRecords(db, roomId, 'settle_before_finalize');
  if (mode === SETTLE_MODE.MONEY && result.totals.creditCents !== result.totals.debitCents) {
    throw err('ERR_INVARIANT_BROKEN', { reason: 'amount_totals', stage: 'settle_before_finalize' });
  }

  // ③ 定稿（状态守卫：只允许 snapshotting → passed）
  await withRoomTx(db, roomId, async (tx, room) => {
    const snap = await tx.collection('settlements').doc(settlementId).get();
    const st = snap.data;
    if (!st || st.roomId !== roomId) throw err('ERR_STATE_DRIFT', { reason: 'settlement_room_mismatch' });
    if (st.status === 'passed') return;
    if (st.status !== 'snapshotting') {
      throw err('ERR_STATE_DRIFT', { reason: 'settlement_not_snapshotting', status: st.status });
    }
    if (room.status !== ROOM_STATUS.SETTLING) throw err('ERR_ROOM_LOCKED');
    guard.assertPendingConsistent(room);
    const p = room.pending || {};
    if (room.activeBatchId || (p.charge && p.charge.count > 0) || p.revoke) {
      throw err('ERR_STATE_DRIFT', { reason: 'pending_before_settle' });
    }
    await tx.collection('settlements').doc(settlementId).update({
      data: { status: 'passed', resolvedAt: clockNow(), result: db.command.set(result) }
    });
    await tx.collection('rooms').doc(roomId).update({
      data: {
        status: ROOM_STATUS.SETTLED,
        settledAt,
        settleExpiresAt: null,
        forceDeleteAt: null,
        activeSettlementId: null,
        pending: db.command.set(emptyPending())
      }
    });
  });

  return result;
}

// ── 分享 token（HMAC-SHA256；不落库，随快照 7 天失效）
let shareSecretWarned = false;
function shareSecret() {
  const secret = process.env.SHARE_SECRET;
  if (!secret || secret.length < 16) {
    if (!shareSecretWarned) {
      console.warn('[share] SHARE_SECRET 未配置或过短（至少 16 字符），分享 token 将不下发/不通过');
      shareSecretWarned = true;
    }
    return null;
  }
  return secret;
}

function b64url(buf) {
  return Buffer.from(buf)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function signShareToken(settlementId, anonymous) {
  const secret = shareSecret();
  if (!secret) return null;
  const payload = b64url(JSON.stringify({ v: 1, sid: settlementId, anonymous: !!anonymous }));
  const sig = b64url(crypto.createHmac('sha256', secret).update(payload).digest());
  return `${payload}.${sig}`;
}

/** 验签；失败返回 null（统一 ERR_SHARE_INVALID，不泄露原因） */
function verifyShareToken(token) {
  if (typeof token !== 'string' || token.indexOf('.') === -1) return null;
  const secret = shareSecret();
  if (!secret) return null;
  const [payload, sig] = token.split('.');
  if (!payload || !sig) return null;
  const expect = b64url(crypto.createHmac('sha256', secret).update(payload).digest());
  const a = Buffer.from(sig);
  const b = Buffer.from(expect);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const obj = JSON.parse(Buffer.from(payload.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
    if (!obj || obj.v !== 1 || !obj.sid) return null;
    return obj;
  } catch (e) {
    return null;
  }
}

/** 脱敏报表（不含 openid / 逐笔 / 头像，PRD 14.3-2） */
function buildShareReport(snapshot, anonymous) {
  const players = (snapshot.participants || []).map((p, i) => ({
    label: anonymous ? `玩家 ${i + 1}` : p.nickName,
    netScore: p.netScore,
    amountCents: p.amountCents === undefined ? null : p.amountCents,
    isMvp: (snapshot.mvpOpenids || []).indexOf(p.openid) >= 0
  }));
  return {
    roomCode: snapshot.roomCode,
    settledAt: snapshot.settledAt,
    playerCount: (snapshot.participants || []).length,
    settleMode: snapshot.settleMode,
    unitPriceCents: snapshot.unitPriceCents,
    players,
    totals: {
      creditCents: snapshot.totals ? snapshot.totals.creditCents : 0,
      debitCents: snapshot.totals ? snapshot.totals.debitCents : 0
    }
  };
}

module.exports = {
  SNAPSHOT_SCHEMA_VERSION,
  SNAPSHOT_RECORD_CHUNK,
  SNAPSHOT_BATCH_CHUNK,
  SNAPSHOT_CHUNK_COLLECTION,
  buildPlayers,
  mvpOf,
  buildResult,
  compactRecords,
  compactBatches,
  chunkDocId,
  writeSnapshotChunks,
  loadSnapshotDetail,
  completeSettlement,
  signShareToken,
  verifyShareToken,
  buildShareReport,
  shareSecret
};
