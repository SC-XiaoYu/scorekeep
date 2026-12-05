'use strict';
/* S3：记录行状态优先级（缺口 A：撤回待确认不得被账平覆盖）+ 批次组头元数据
 * C-S3A 撤回待确认优先于账平/待对账；C-S3B 非撤回账平回归（含各存储态）；
 * C-S3C 全批 revoked → 组头「已撤回」；C-S3D 撤回期间组头影响范围（只整数「分」）；
 * C-S3E 组头常态标题/金额/色调 + 页面接线静态守卫；C-S3F store.decorate 端到端接线；
 * C-S3G（T16 修复）默认设置下整批撤回仍保留仅组头壳；
 * C-S3H 批内行状态不重复（批次态走 tags、第二行只放存储态）；
 * C-S3I 单笔行第二行用派生态（撤回期间显示「撤回待确认」）；C-S3J 批内行对照（批次态只走 tags）。
 */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { installEnv } = require('../helpers/ui-env');

installEnv();

const label = require('../../packages/core/src/label');
const store = require('../../miniprogram/services/room-store');
const prefs = require('../../miniprogram/utils/settings');

const T12 = Date.parse('2026-12-04T12:00:00+08:00');
const T16 = Date.parse('2026-12-04T16:00:00+08:00');
const ROOT = path.resolve(__dirname, '../..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

function pendingRevoke(over) {
  return Object.assign(
    {
      requestId: 'rev1',
      initiatorOpenid: 'B',
      targetType: 'batch',
      targetIds: ['r1', 'r2'],
      unitAt: T12,
      unitAmount: 20,
      affected: [
        { openid: 'A', delta: 20 },
        { openid: 'B', delta: -20 }
      ],
      requiredOpenids: ['A'],
      approvedOpenids: []
    },
    over
  );
}

test('C-S3A 撤回待确认优先于账平/待对账（缺口 A：balanced + revokePending 不得显示账平）', () => {
  const balanced = { status: 'balanced', creditTotal: 20, debitTotal: 20 };
  const row = label.recordRowStatus({ status: 'effective' }, { batch: balanced, revokePending: true });
  assert.strictEqual(row.text, '撤回待确认');
  assert.strictEqual(row.tone, 'warn');
  assert.notStrictEqual(row.text, '账平', '撤回期间不得被账平覆盖');

  // 收集中/对账中的批次同样不能覆盖派生态
  for (const status of ['collecting', 'reconciling']) {
    const pending = label.recordRowStatus({ status: 'effective' }, { batch: { status }, revokePending: true });
    assert.strictEqual(pending.text, '撤回待确认', `${status} 批次被撤回时行状态应为撤回待确认`);
  }

  // 组头不因「待撤回」而变成「已撤回」（全批 revoked 才算已撤回）
  const meta = label.recordGroupMeta(balanced, { revokeScope: pendingRevoke(), now: T16 });
  assert.strictEqual(meta.statusTitle, '本次对账 · 账平');
  assert.strictEqual(meta.allRevoked, false);
});

test('C-S3B 非撤回的账平批次仍显示账平（回归），其余存储态不受影响', () => {
  assert.strictEqual(label.recordRowStatus({ status: 'effective' }, { batch: { status: 'balanced' } }).text, '账平');
  assert.strictEqual(label.recordRowStatus({ status: 'effective' }, { batch: { status: 'collecting' } }).text, '待对账');
  assert.strictEqual(label.recordRowStatus({ status: 'effective' }, { batch: { status: 'reconciling' } }).text, '待对账');
  assert.strictEqual(label.recordRowStatus({ status: 'pending_reconcile' }, { batch: { status: 'collecting' } }).text, '待对账');
  assert.strictEqual(label.recordRowStatus({ status: 'revoked' }, { batch: { status: 'balanced' } }).text, '已撤回');
  assert.strictEqual(label.recordRowStatus({ status: 'rejected' }).text, '已拒绝');
  assert.strictEqual(label.recordRowStatus({ status: 'unbalanced_cancelled' }).text, '账不平已撤销');
  // 无批次时完全走存储态
  assert.strictEqual(label.recordRowStatus({ status: 'effective' }).text, '已生效');
});

test('C-S3C 全批记录都 revoked 时组头状态文案为「已撤回」（PRD 4.8.4），否则回落常态标题', () => {
  // R1：组头 title 改为人称标题，批次状态文案统一走 statusTitle 兼容字段
  const allRevoked = label.recordGroupMeta({ status: 'balanced', creditTotal: 30, debitTotal: 30 }, { allRevoked: true });
  assert.strictEqual(allRevoked.statusTitle, '本次对账 · 已撤回');
  assert.ok(allRevoked.statusTitle.indexOf('账平') < 0, '已撤回批次不得再显示账平');
  assert.strictEqual(allRevoked.tone, 'muted');
  assert.strictEqual(allRevoked.derived, 'all_revoked');

  const normal = label.recordGroupMeta({ status: 'balanced', creditTotal: 30, debitTotal: 30 });
  assert.strictEqual(normal.statusTitle, '本次对账 · 账平');
  assert.strictEqual(normal.tone, 'brand');

  // 被拒/取消/重新输入覆盖后回落常态标题（由批次存储态决定）
  assert.strictEqual(label.recordGroupMeta({ status: 'cancelled', closeTrigger: 'reinput' }).statusTitle, '本次对账 · 已重新输入');
  assert.strictEqual(
    label.recordGroupMeta({ status: 'cancelled', closeTrigger: 'unbalanced' }).statusTitle,
    '本次对账 · 账不平已撤销'
  );
  assert.strictEqual(label.recordGroupMeta({ status: 'cancelled' }).tone, 'danger');
  assert.strictEqual(label.recordGroupMeta({ status: 'reconciling' }).statusTitle, '本次对账 · 对账中');
  assert.strictEqual(label.recordGroupMeta({ status: 'collecting' }).statusTitle, '本次对账 · 收集中');
});

test('C-S3D 撤回期间组头影响范围：影响 N 人 / 合计 X 分 / 时间，且只用整数「分」', () => {
  const meta = label.recordGroupMeta(
    { status: 'balanced', creditTotal: 20, debitTotal: 20 },
    { revokeScope: pendingRevoke(), now: T16 }
  );
  assert.strictEqual(meta.revokePeople, 2);
  assert.strictEqual(meta.revokeAmount, 20);
  assert.ok(meta.revokeLine.startsWith('撤回待确认'), `影响行应以撤回待确认起头：${meta.revokeLine}`);
  assert.ok(meta.revokeLine.indexOf('影响 2 人') >= 0, `缺少人数：${meta.revokeLine}`);
  assert.ok(meta.revokeLine.indexOf('合计 20 分') >= 0, `缺少合计分：${meta.revokeLine}`);
  assert.ok(meta.revokeLine.indexOf('12:00') >= 0, `缺少撤回时间：${meta.revokeLine}`);
  assert.ok(!/[¥$]/.test(meta.revokeLine), `不得出现货币符号：${meta.revokeLine}`);
  assert.ok(!/元/.test(meta.revokeLine), `不得出现「元」：${meta.revokeLine}`);
  assert.ok(!/\d+\.\d+/.test(meta.revokeLine), `金额必须是整数分：${meta.revokeLine}`);
  assert.ok(!/undefined|NaN|null/.test(meta.revokeLine), `不得出现 undefined/NaN：${meta.revokeLine}`);

  // 存量 pending 缺 unitAmount：按 Σ正 delta 退化，仍不得出现 NaN
  const legacy = label.revokeScopeSummary({ affected: [{ openid: 'A', delta: 15 }], unitAt: T12 }, { now: T16 });
  assert.ok(legacy.text.indexOf('合计 15 分') >= 0, `缺 unitAmount 时应按正回退量补：${legacy.text}`);

  // 极端空数据：只保留「撤回待确认」，不输出 0 分 / undefined
  const empty = label.revokeScopeSummary({}, { now: T16 });
  assert.strictEqual(empty.text, '撤回待确认');
  assert.strictEqual(empty.people, 0);

  // 单行标注：我在 affected 且 delta≠0 才显示，符号与后端一致
  assert.strictEqual(label.revokeMineText(pendingRevoke().affected, 'A'), '我 +20');
  assert.strictEqual(label.revokeMineText(pendingRevoke().affected, 'B'), '我 -20');
  assert.strictEqual(label.revokeMineText(pendingRevoke().affected, 'C'), '');
  assert.strictEqual(label.revokeMineText([{ openid: 'A', delta: 0 }], 'A'), '');
  assert.strictEqual(label.revokeMineText(null, 'A'), '');
});

test('C-S3E 页面接线静态守卫：store 复用纯函数、WXML 渲染组头与影响行', () => {
  const storeJs = read('miniprogram/services/room-store.js');
  assert.ok(storeJs.indexOf('label.recordRowStatus(') >= 0, 'room-store 需复用 label.recordRowStatus');
  assert.ok(storeJs.indexOf('label.recordGroupMeta(') >= 0, 'room-store 需复用 label.recordGroupMeta');
  assert.ok(storeJs.indexOf("statusText = '账平'") < 0, 'store 不得再内联无条件覆盖账平（缺口 A 回归）');

  const listWxml = read('miniprogram/components/record-list/record-list.wxml');
  assert.ok(listWxml.indexOf('class="record') >= 0, '批次分支需渲染组头行（与记录行同一行容器类 .record）');
  assert.ok(listWxml.indexOf('{{item.titlePrefix}}') >= 0, '组头需渲染人称标题（R1 titlePrefix）');
  assert.ok(listWxml.indexOf('{{item.titleAmount}}') >= 0, '组头需渲染金额（R1 titleAmount）');
  assert.ok(listWxml.indexOf('{{item.revokeLine}}') >= 0, '撤回期间组头需渲染影响范围');
  assert.ok(listWxml.indexOf('onRevokeBatch') >= 0, '组头需保留撤回本批入口');
  assert.ok(!/¥|\$/.test(listWxml), 'WXML 不得出现货币符号');

  const itemWxml = read('miniprogram/components/record-item/record-item.wxml');
  assert.ok(itemWxml.indexOf('class="record') >= 0, '记录行需与批次组头共用 .record 行容器类');
  assert.ok(itemWxml.indexOf('{{record.revokeMineText}}') >= 0, '行内需渲染「我 ±N」标注');

  const listWxss = read('miniprogram/components/record-list/record-list.wxss');
  for (const cls of ['.record', '.rec-main', '.rec-title', '.rec-meta', '.rec-arrow']) {
    assert.ok(listWxss.indexOf(cls) >= 0, `组头样式缺失：${cls}`);
  }
  assert.ok(/var\(--/.test(listWxss), '组头样式需复用设计令牌');
});

test('C-S3F store.decorate 端到端：撤回期间行状态为撤回待确认、组头带影响范围', () => {
  const members = [
    { openid: 'A', nickName: '小A' },
    { openid: 'B', nickName: '小B' }
  ];
  const records = [
    { _id: 'r1', type: 'unspecified', direction: 'credit', creatorOpenid: 'A', amount: 20, status: 'effective', batchId: 'b1', createdAt: T12, seq: 1 },
    { _id: 'r2', type: 'unspecified', direction: 'debit', creatorOpenid: 'B', amount: 20, status: 'effective', batchId: 'b1', createdAt: T12, seq: 2 }
  ];
  const batches = [{ _id: 'b1', status: 'balanced', creditTotal: 20, debitTotal: 20, diff: 0, createdAt: T12, closedAt: T12 }];

  function decorate(revoke) {
    const st = store.get();
    Object.assign(st, {
      room: { status: 'playing', pending: { revoke }, activeBatchId: null },
      me: { openid: 'A' },
      members,
      records,
      batches,
      latestUnit: null,
      permissions: {},
      pendingCharge: null
    });
    store.decorate();
    return st;
  }

  const during = decorate(pendingRevoke());
  for (const row of during.records) {
    assert.strictEqual(row.statusText, '撤回待确认', `撤回期间行状态不得为账平：${row._id} = ${row.statusText}`);
  }
  // 行内标注是「我的回退量」，同一 pending 下各目标行一致（A 的回退量 +20）
  for (const row of during.records) assert.strictEqual(row.revokeMineText, '我 +20');
  // 换成 B 视角：回退量为负，符号必须跟随后端 delta
  const st = store.get();
  st.me = { openid: 'B' };
  store.decorate();
  for (const row of st.records) assert.strictEqual(row.revokeMineText, '我 -20');
  const group = during.groups.find((g) => g.type === 'batch');
  assert.ok(group, '批次组应存在');
  assert.strictEqual(group.statusTitle, '本次对账 · 账平');
  assert.ok(group.revokeLine.indexOf('影响 2 人') >= 0, `组头缺影响人数：${group.revokeLine}`);
  assert.ok(group.revokeLine.indexOf('合计 20 分') >= 0, `组头缺合计分：${group.revokeLine}`);

  // 撤回结束后：行回到账平、组头回落常态（不回退缺口 A 的修复）
  const after = decorate(null);
  for (const row of after.records) assert.strictEqual(row.statusText, '账平');
  const afterGroup = after.groups.find((g) => g.type === 'batch');
  assert.strictEqual(afterGroup.revokeLine, '');
  assert.strictEqual(afterGroup.statusTitle, '本次对账 · 账平');
});

test('C-S3G 默认设置下整批已撤回：整组不输出（R1 删除仅组头壳），单笔已撤回仍按设置过滤', () => {
  const members = [
    { openid: 'A', nickName: '小A' },
    { openid: 'B', nickName: '小B' }
  ];
  const revokedRecords = [
    { _id: 'r1', type: 'unspecified', direction: 'credit', creatorOpenid: 'A', amount: 20, status: 'revoked', batchId: 'b1', createdAt: T12, seq: 1 },
    { _id: 'r2', type: 'unspecified', direction: 'debit', creatorOpenid: 'B', amount: 20, status: 'revoked', batchId: 'b1', createdAt: T12, seq: 2 }
  ];
  const batches = [{ _id: 'b1', status: 'balanced', creditTotal: 20, debitTotal: 20, diff: 0, createdAt: T12, closedAt: T12 }];

  function decorateWith(records) {
    const st = store.get();
    Object.assign(st, {
      room: { status: 'playing', pending: {}, activeBatchId: null },
      me: { openid: 'A' },
      members,
      records,
      batches,
      latestUnit: null,
      permissions: {},
      pendingCharge: null
    });
    // 默认设置：hideInvalid=true 且 showInvalidTypes=[]（ui-env 未写入任何存储 → 全默认）
    assert.strictEqual(prefs.hideInvalid(), true, '前提：默认隐藏失效记录');
    assert.deepStrictEqual(prefs.showInvalidTypes(), [], '前提：默认不显示任何失效类型');
    store.decorate();
    return st;
  }

  // 默认设置：整批 revoked 记录被隐藏 → 该批整组不输出（不再保留「本次对账 · 已撤回」组头壳）
  const st = decorateWith(revokedRecords);
  assert.strictEqual(st.records.length, 0, '单笔记录的既有隐藏语义不变：记录仍被隐藏');
  assert.strictEqual(
    st.groups.filter((g) => g.type === 'batch' && g.batchId === 'b1').length,
    0,
    '整批已撤回不得再输出组头壳'
  );
  assert.ok(
    !st.groups.some((g) => g.shell || g.hiddenHint),
    '不得再出现 shell / hiddenHint 分支'
  );

  // 单笔（无批次）已撤回记录：仍然整行隐藏，不产生任何组（不改变既有语义）
  const single = decorateWith([
    { _id: 'r3', type: 'pay', status: 'revoked', fromOpenid: 'A', toOpenid: 'B', amount: 5, batchId: null, createdAt: T12, seq: 3 }
  ]);
  assert.strictEqual(single.records.length, 0);
  assert.strictEqual(single.groups.length, 0, '无批次归属的已撤回单笔不得生成组');

  // 批内只有部分记录可显示：既保留可见记录，也不误判为整批已撤回
  const mixed = decorateWith([
    { _id: 'r4', type: 'pay', status: 'effective', fromOpenid: 'A', toOpenid: 'B', amount: 5, batchId: 'b1', createdAt: T12, seq: 4 },
    { _id: 'r5', type: 'pay', status: 'revoked', fromOpenid: 'B', toOpenid: 'A', amount: 5, batchId: 'b1', createdAt: T12, seq: 5 }
  ]);
  const mixedGroup = mixed.groups.find((g) => g.type === 'batch' && g.batchId === 'b1');
  assert.ok(mixedGroup, '部分可见的批次组仍存在');
  assert.strictEqual(mixedGroup.records.length, 1, '可见记录保留');
  assert.strictEqual(mixedGroup.allRevoked, false, '部分记录未撤回不得标为已撤回');
  assert.strictEqual(mixedGroup.hiddenHint, undefined, '组头壳提示字段已删除');
});

test('C-S3H 批内行状态不重复：批次态只走 tags，第二行 metaText 只放记录自身存储态', () => {
  const members = [
    { openid: 'A', nickName: '小A' },
    { openid: 'B', nickName: '小B' }
  ];
  // 与 room-store.js 的 BATCH_STATE_TAGS 同口径（只这三枚文案由 tags 承载）
  const BATCH_TAGS = ['账平', '待对账', '撤回待确认'];

  function decorateWith(records, batchStatus, revoke) {
    const st = store.get();
    Object.assign(st, {
      room: { status: 'playing', pending: { revoke: revoke || null }, activeBatchId: null },
      me: { openid: 'A' },
      members,
      records,
      batches: [
        { _id: 'b1', status: batchStatus, creditTotal: 20, debitTotal: 20, diff: 0, createdAt: T12, closedAt: T12 }
      ],
      latestUnit: null,
      permissions: {},
      pendingCharge: null
    });
    store.decorate();
    return st;
  }

  const rowOf = (status) => [
    { _id: 'r1', type: 'unspecified', direction: 'credit', creatorOpenid: 'A', amount: 20, status, batchId: 'b1', createdAt: T12, seq: 1 }
  ];

  // 四类场景：账平 / 对账中 / 对账中且记录自身仍是 pending_reconcile / 撤回期间
  const cases = [
    { name: '账平批次 + 已生效', batchStatus: 'balanced', status: 'effective', revoke: null, tag: '账平', storage: '已生效' },
    { name: '对账中批次 + 已生效', batchStatus: 'collecting', status: 'effective', revoke: null, tag: '待对账', storage: '已生效' },
    { name: '对账中批次 + 记录自身待对账', batchStatus: 'reconciling', status: 'pending_reconcile', revoke: null, tag: null, storage: '待对账' },
    { name: '撤回期间 + 已生效', batchStatus: 'balanced', status: 'effective', revoke: pendingRevoke(), tag: '撤回待确认', storage: '已生效' }
  ];

  for (const c of cases) {
    const row = decorateWith(rowOf(c.status), c.batchStatus, c.revoke).records[0];
    assert.ok(row, `记录缺失：${c.name}`);
    // 第二行只放记录自身存储态（label.recordStatusMeta(r.status, false)），不承载派生态 / 批次态
    assert.ok(row.metaText.indexOf(c.storage) >= 0, `${c.name}：第二行应为存储态「${c.storage}」，实际 ${row.metaText}`);
    const tagState = row.tags.filter((t) => BATCH_TAGS.indexOf(t) >= 0);
    assert.deepStrictEqual(tagState, c.tag ? [c.tag] : [], `${c.name}：批次态标签不符 ${JSON.stringify(row.tags)}`);
    // 锁死：同一状态不得在第二行与 tags 各出现一次
    for (const t of tagState) {
      assert.ok(row.metaText.indexOf(t) < 0, `${c.name}：第二行与标签重复「${t}」→ ${row.metaText}`);
    }
  }
});

test('C-S3I 单笔行（无 batchId）第二行用派生态：撤回期间仍显示「撤回待确认」', () => {
  const members = [
    { openid: 'A', nickName: '小A' },
    { openid: 'B', nickName: '小B' }
  ];
  const single = (status) => [
    { _id: 'r1', type: 'pay', fromOpenid: 'A', toOpenid: 'B', amount: 20, status, batchId: null, createdAt: T12, seq: 1 }
  ];

  function decorateWith(records, revoke) {
    const st = store.get();
    Object.assign(st, {
      room: { status: 'playing', pending: { revoke: revoke || null }, activeBatchId: null },
      me: { openid: 'A' },
      members,
      records,
      batches: [],
      latestUnit: null,
      permissions: {},
      pendingCharge: null
    });
    store.decorate();
    return st;
  }

  // 单笔 + 撤回待确认：tags 不承载派生态，第二行必须自己显示撤回待确认（F-1 回归锁）
  const pendingRow = decorateWith(single('effective'), pendingRevoke()).records[0];
  assert.ok(pendingRow, '单笔记录不应被隐藏');
  assert.ok(
    pendingRow.metaText.indexOf('撤回待确认') >= 0,
    `单笔撤回期间第二行应为「撤回待确认」，实际 ${pendingRow.metaText}`
  );
  assert.ok(pendingRow.metaText.indexOf('已生效') < 0, `单笔撤回期间不得再显示存储态，实际 ${pendingRow.metaText}`);
  assert.deepStrictEqual(pendingRow.tags, [], `单笔行不得出现批次标签，实际 ${JSON.stringify(pendingRow.tags)}`);
  // 语义字段不因第二行修复而改变
  assert.strictEqual(pendingRow.statusText, '撤回待确认');
  assert.strictEqual(pendingRow.tone, 'warn');
  assert.strictEqual(pendingRow.strike, false);
  assert.strictEqual(pendingRow.revokeMineText, '我 +20');

  // 单笔常态：回到存储态
  const normalRow = decorateWith(single('effective'), null).records[0];
  assert.ok(normalRow.metaText.indexOf('已生效') >= 0, `单笔常态第二行应为「已生效」，实际 ${normalRow.metaText}`);
  assert.ok(normalRow.metaText.indexOf('撤回待确认') < 0, `单笔常态不得出现撤回待确认，实际 ${normalRow.metaText}`);
  assert.deepStrictEqual(normalRow.tags, []);
  assert.strictEqual(normalRow.statusText, '已生效');
});

test('C-S3J 批内行对照：撤回期间批次态只走 tags，第二行仍为存储态且不重复', () => {
  const members = [
    { openid: 'A', nickName: '小A' },
    { openid: 'B', nickName: '小B' }
  ];
  const st = store.get();
  Object.assign(st, {
    room: { status: 'playing', pending: { revoke: pendingRevoke() }, activeBatchId: null },
    me: { openid: 'A' },
    members,
    records: [
      { _id: 'r1', type: 'unspecified', direction: 'credit', creatorOpenid: 'A', amount: 20, status: 'effective', batchId: 'b1', createdAt: T12, seq: 1 }
    ],
    batches: [{ _id: 'b1', status: 'balanced', creditTotal: 20, debitTotal: 20, diff: 0, createdAt: T12, closedAt: T12 }],
    latestUnit: null,
    permissions: {},
    pendingCharge: null
  });
  store.decorate();
  const row = st.records[0];
  assert.ok(row, '批内记录不应被隐藏');
  assert.deepStrictEqual(
    row.tags.filter((t) => ['账平', '待对账', '撤回待确认'].indexOf(t) >= 0),
    ['撤回待确认'],
    `批内撤回期间批次态应只走 tags，实际 ${JSON.stringify(row.tags)}`
  );
  assert.ok(row.tags.indexOf('对账') >= 0, '批内行需保留「对账」标签');
  assert.ok(row.metaText.indexOf('已生效') >= 0, `批内行第二行应为存储态「已生效」，实际 ${row.metaText}`);
  // 不重复：批次态文案不得同时出现在第二行
  assert.ok(row.metaText.indexOf('撤回待确认') < 0, `第二行与标签重复「撤回待确认」→ ${row.metaText}`);
  assert.ok(row.metaText.indexOf('账平') < 0, `第二行与标签重复「账平」→ ${row.metaText}`);
  assert.strictEqual(row.statusText, '撤回待确认');
});
