'use strict';
/* R1：三类记录行统一字段（指定收付 / 不指定收付 / 批次组头）+ 金额着色四口径 + 批次默认收起
 * C-RD1 三类行字段齐全：titlePrefix / titleAmount / amountClass / tags / metaText（HH:mm · 已生效）；
 * C-RD2 金额着色四口径：我收到 pos、我支付 neg、与我无关的指定收付中性、不指定收付按 direction；
 * C-RD3 批次默认收起 collapsed=true、canRevokeBatch 只给最近计分单元、整批已撤回不进入 groups。
 */
const { test } = require('node:test');
const assert = require('node:assert');
const { installEnv } = require('../helpers/ui-env');

installEnv();

const store = require('../../miniprogram/services/room-store');

const MEMBERS = [
  { openid: 'A', nickName: '雨' },
  { openid: 'B', nickName: '杨' },
  { openid: 'C', nickName: '微信用户' }
];

/** 构造一次快照并 decorate（时间用「现在」，保证 metaText 落在同一上海日 → HH:mm） */
function decorateWith(over) {
  const o = over || {};
  const at = Date.now();
  const st = store.get();
  Object.assign(st, {
    room: { status: 'playing', pending: {}, activeBatchId: null },
    me: { openid: 'A' },
    members: MEMBERS,
    records: o.records || [],
    batches: o.batches || [],
    latestUnit: o.latestUnit || null,
    permissions: o.permissions || {},
    pendingCharge: null
  });
  store.decorate();
  return st;
}

function batchRecords(at) {
  return [
    // 指定收付：我收到 / 我支付 / 与我无关
    { _id: 'p1', type: 'pay', status: 'effective', fromOpenid: 'B', toOpenid: 'A', amount: 10, batchId: null, createdAt: at, seq: 1 },
    { _id: 'p2', type: 'pay', status: 'effective', fromOpenid: 'A', toOpenid: 'B', amount: 10, batchId: null, createdAt: at, seq: 2 },
    { _id: 'p3', type: 'charge', status: 'effective', fromOpenid: 'C', toOpenid: 'B', amount: 10, batchId: null, createdAt: at, seq: 3 },
    // 不指定收付（账平批次内）
    { _id: 'u1', type: 'unspecified', direction: 'debit', creatorOpenid: 'A', amount: 5, status: 'effective', batchId: 'b1', createdAt: at, seq: 4 },
    { _id: 'u2', type: 'unspecified', direction: 'credit', creatorOpenid: 'B', amount: 5, status: 'effective', batchId: 'b1', createdAt: at, seq: 5 }
  ];
}

function balancedBatch(at) {
  return [
    {
      _id: 'b1',
      status: 'balanced',
      initiatorOpenid: 'A',
      creditTotal: 5,
      debitTotal: 5,
      diff: 0,
      createdAt: at,
      closedAt: at,
      matchings: [{ fromOpenid: 'A', toOpenid: 'B', amount: 5 }],
      entries: [
        { openid: 'A', direction: 'debit', amount: 5 },
        { openid: 'B', direction: 'credit', amount: 5 }
      ]
    }
  ];
}

test('C-RD1 三类行字段齐全：titlePrefix/titleAmount/amountClass/tags/metaText，metaText=HH:mm · 已生效', () => {
  const at = Date.now();
  const st = decorateWith({ records: batchRecords(at), batches: balancedBatch(at) });
  const byId = {};
  for (const r of st.records) byId[r._id] = r;

  for (const id of ['p1', 'p2', 'p3', 'u1', 'u2']) {
    const row = byId[id];
    assert.ok(row, `记录缺失：${id}`);
    assert.strictEqual(typeof row.titlePrefix, 'string', `${id} 缺 titlePrefix`);
    assert.ok(row.titlePrefix.length > 0, `${id} titlePrefix 为空`);
    assert.strictEqual(typeof row.titleAmount, 'number', `${id} titleAmount 必须是数字`);
    assert.ok(['pos', 'neg', ''].indexOf(row.amountClass) >= 0, `${id} amountClass 非法：${row.amountClass}`);
    assert.ok(Array.isArray(row.tags), `${id} tags 必须是数组`);
    assert.ok(/^\d{2}:\d{2} · 已生效$/.test(row.metaText), `${id} metaText 形态不符：${row.metaText}`);
    assert.ok(
      !/[\u00A5$]/.test(row.titlePrefix + row.metaText) && row.metaText.indexOf('\u5143') < 0,
      `${id} 金额单位只能是「分」`
    );
  }

  // 指定收付：标题前缀到金额前，无 tags
  assert.strictEqual(byId.p1.titlePrefix, '杨 付 我 ');
  assert.strictEqual(byId.p1.titleAmount, 10);
  assert.deepStrictEqual(byId.p1.tags, []);
  // 不指定收付：「我 付 」+ [对账, 账平]（批次状态文本由 tags 承载）
  assert.strictEqual(byId.u1.titlePrefix, '我 付 ');
  assert.strictEqual(byId.u1.titleAmount, 5);
  assert.deepStrictEqual(byId.u1.tags, ['对账', '账平']);
  // 批内「收」行前缀是「杨 收 」，金额是配平后金额
  assert.strictEqual(byId.u2.titlePrefix, '杨 收 ');

  // 批次组头：同一套字段名 + 组头专属 tag/title
  const group = st.groups.find((g) => g.type === 'batch' && g.batchId === 'b1');
  assert.ok(group, '账平批次组应存在');
  for (const key of ['titlePrefix', 'titleAmount', 'amountClass', 'tags', 'metaText', 'title']) {
    assert.ok(Object.prototype.hasOwnProperty.call(group, key), `组头缺字段：${key}`);
  }
  assert.strictEqual(group.title, '我 支付 5 分');
  assert.strictEqual(group.titlePrefix, '我 支付 ');
  assert.strictEqual(group.titleAmount, 5);
  assert.deepStrictEqual(group.tags, ['对账']);
  assert.strictEqual(group.tag, '对账');
  assert.ok(/^\d{2}:\d{2} · 已生效$/.test(group.metaText), `组头 metaText 形态不符：${group.metaText}`);
  assert.ok(group.title.indexOf(':') < 0, '组头标题行不得含时间');
});

test('C-RD2 金额着色四口径：我收到 pos / 我支付 neg / 无关指定收付中性 / 不指定按 direction', () => {
  const at = Date.now();
  const st = decorateWith({ records: batchRecords(at), batches: balancedBatch(at) });
  const byId = {};
  for (const r of st.records) byId[r._id] = r;

  assert.strictEqual(byId.p1.amountClass, 'pos', '杨 付 我 = 我收到 → pos');
  assert.strictEqual(byId.p2.amountClass, 'neg', '我 付 杨 = 我支付 → neg');
  assert.strictEqual(byId.p3.amountClass, '', '杨 收 微信用户 = 与我无关 → 中性（空类）');
  assert.strictEqual(byId.u1.amountClass, 'neg', '不指定 debit → neg');
  assert.strictEqual(byId.u2.amountClass, 'pos', '不指定 credit → pos');

  const group = st.groups.find((g) => g.type === 'batch' && g.batchId === 'b1');
  assert.strictEqual(group.amountClass, 'neg', '组头金额口径与记录行一致（我的净变化 -5 → neg）');
});

test('C-RD3 批次默认收起 + canRevokeBatch 只给最近计分单元 + 整批已撤回整组不输出', () => {
  const at = Date.now();
  const records = batchRecords(at).concat([
    // 第二个批次：整批已撤回 → 默认设置下整组不输出
    { _id: 'v1', type: 'unspecified', direction: 'debit', creatorOpenid: 'A', amount: 8, status: 'revoked', batchId: 'b2', createdAt: at, seq: 6 },
    { _id: 'v2', type: 'unspecified', direction: 'credit', creatorOpenid: 'C', amount: 8, status: 'revoked', batchId: 'b2', createdAt: at, seq: 7 }
  ]);
  const batches = balancedBatch(at).concat([
    {
      _id: 'b2',
      status: 'balanced',
      initiatorOpenid: 'A',
      creditTotal: 8,
      debitTotal: 8,
      diff: 0,
      createdAt: at,
      closedAt: at,
      matchings: [{ fromOpenid: 'A', toOpenid: 'C', amount: 8 }]
    }
  ]);
  const st = decorateWith({
    records,
    batches,
    latestUnit: { type: 'batch', batchId: 'b1' },
    permissions: { canRevoke: true }
  });

  const b1 = st.groups.find((g) => g.type === 'batch' && g.batchId === 'b1');
  assert.ok(b1, '最近计分单元的批次组应存在');
  assert.strictEqual(b1.collapsed, true, '批次默认收起');
  assert.strictEqual(b1.canRevokeBatch, true, '最近计分单元可撤回本批');

  assert.strictEqual(
    st.groups.filter((g) => g.type === 'batch' && g.batchId === 'b2').length,
    0,
    '整批已撤回（记录被默认隐藏）不得再输出组头壳'
  );
  assert.ok(
    !st.groups.some((g) => g.shell || g.hiddenHint),
    '不得再出现 shell / hiddenHint 分支'
  );
});
