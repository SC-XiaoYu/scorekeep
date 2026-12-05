'use strict';
/* T41：记录行展开明细（detailLines）结构化契约
 * C-DL1 不指定·应收：申报 → 来源（同批 matchings 汇总一行）→ 尾注「HH:mm · 已生效」；
 * C-DL2 不指定·应付：第二行 label 为「去向」；
 * C-DL3 指定支付：指定（付款人 → 收款人）+ 双方视角 + 尾注；
 * C-DL4 指定收取：指定 label + 方向文案（付款人/收款人）正确；
 * C-DL5 失效（撤回）记录仍生成明细（尾注取存储态），且全量文本只用「分」；
 * C-DL6 WXML 静态守卫：遍历 record.detailLines、tone === 'note' 分支、胶囊 label、操作区仍在展开区底部。
 * T43 追加：
 * C-DL7 指定收取·待确认（F1）：不得出现「双方申报一致」，输出「待 {付款人} 确认」；
 * C-DL8 指定收取四态（F1）：仅 effective 输出「双方申报一致」，rejected/cancelled/revoked 输出「该笔未生效（…）」；
 * C-DL9 尾注格式（F2）：跨日记录尾注仍为 HH:mm · 已生效，第二行 metaText 保持 format.timeText；
 * C-DL10 record-list.wxss 静态守卫（F6）：批次大胶囊底/圆角/内层反转 + 深色描边 + 无写死色值。
 */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { installEnv, MP } = require('../helpers/ui-env');

installEnv();

const store = require('../../miniprogram/services/room-store');
const label = require('../../packages/core/src/label');

const MEMBERS = [
  { openid: 'A', nickName: '雨' },
  { openid: 'B', nickName: '杨' },
  { openid: 'C', nickName: '微信用户' }
];
const NOTE_RE = /^\d{2}:\d{2} · 已生效$/;

/** 构造快照并 decorate（me = A，时间取「现在」保证落在同一上海日） */
function decorateWith(records, batches) {
  const at = Date.now();
  const st = store.get();
  Object.assign(st, {
    room: { status: 'playing', pending: {}, activeBatchId: null },
    me: { openid: 'A' },
    members: MEMBERS,
    records: records(at),
    batches: batches ? batches(at) : [],
    latestUnit: null,
    permissions: {},
    pendingCharge: null
  });
  store.decorate();
  return st;
}

function rowById(st, id) {
  const row = st.records.find((r) => r._id === id);
  assert.ok(row, `记录缺失：${id}`);
  return row;
}

test('C-DL1 不指定·应收：申报/来源/尾注三段，来源汇总成一行', () => {
  const st = decorateWith(
    (at) => [
      { _id: 'u1', type: 'unspecified', direction: 'credit', creatorOpenid: 'A', amount: 10, status: 'effective', batchId: 'b1', createdAt: at, seq: 1 }
    ],
    (at) => [
      {
        _id: 'b1',
        status: 'balanced',
        initiatorOpenid: 'A',
        matchings: [
          { fromOpenid: 'B', toOpenid: 'A', amount: 5 },
          { fromOpenid: 'C', toOpenid: 'A', amount: 5 }
        ],
        createdAt: at,
        closedAt: at
      }
    ]
  );
  const row = rowById(st, 'u1');
  assert.ok(Array.isArray(row.detailLines), 'detailLines 必须是数组');
  assert.strictEqual(row.detailLines.length, 3);
  assert.deepStrictEqual(row.detailLines[0], { label: '申报', text: '我 应收 10 分' });
  assert.strictEqual(row.detailLines[1].label, '来源');
  assert.strictEqual(row.detailLines[1].text, '杨 5 分 · 微信用户 5 分', '多条来源必须汇总成一行');
  assert.strictEqual(row.detailLines[2].tone, 'note');
  assert.ok(NOTE_RE.test(row.detailLines[2].text), `尾注形态不符：${row.detailLines[2].text}`);
  assert.strictEqual(row.detailLines[2].label, undefined, '尾注无 label');
  // 兼容字段：与明细同量、拍平为字符串
  assert.deepStrictEqual(row.details, ['申报 我 应收 10 分', '来源 杨 5 分 · 微信用户 5 分', row.detailLines[2].text]);
});

test('C-DL2 不指定·应付：第二行 label 为「去向」', () => {
  const st = decorateWith(
    (at) => [
      { _id: 'u2', type: 'unspecified', direction: 'debit', creatorOpenid: 'A', amount: 5, status: 'effective', batchId: 'b1', createdAt: at, seq: 1 }
    ],
    (at) => [
      {
        _id: 'b1',
        status: 'balanced',
        initiatorOpenid: 'A',
        matchings: [{ fromOpenid: 'A', toOpenid: 'B', amount: 5 }],
        createdAt: at,
        closedAt: at
      }
    ]
  );
  const row = rowById(st, 'u2');
  assert.deepStrictEqual(row.detailLines[0], { label: '申报', text: '我 应付 5 分' });
  assert.strictEqual(row.detailLines[1].label, '去向');
  assert.strictEqual(row.detailLines[1].text, '杨 5 分');
  assert.ok(NOTE_RE.test(row.detailLines[2].text));
});

test('C-DL3 指定支付：指定行 + 双方视角 + 尾注', () => {
  const st = decorateWith((at) => [
    { _id: 'p1', type: 'pay', status: 'effective', fromOpenid: 'B', toOpenid: 'A', amount: 10, batchId: null, createdAt: at, seq: 1 }
  ]);
  const row = rowById(st, 'p1');
  assert.deepStrictEqual(row.detailLines[0], { label: '指定', text: '杨 → 我 10 分' });
  assert.strictEqual(row.detailLines[1].text, '双方申报一致：杨 付 10 分 · 我 收 10 分');
  assert.strictEqual(row.detailLines[1].tone, 'note');
  assert.ok(NOTE_RE.test(row.detailLines[2].text), `尾注形态不符：${row.detailLines[2].text}`);
  assert.strictEqual(row.detailLines.length, 3);
});

test('C-DL4 指定收取：指定 label + 付款人/收款人方向文案正确', () => {
  const st = decorateWith((at) => [
    { _id: 'c1', type: 'charge', status: 'effective', fromOpenid: 'C', toOpenid: 'A', amount: 10, batchId: null, createdAt: at, seq: 1 }
  ]);
  const row = rowById(st, 'c1');
  assert.strictEqual(row.detailLines[0].label, '指定');
  assert.strictEqual(row.detailLines[0].text, '微信用户 → 我 10 分', '指定行 = 付款人 → 收款人');
  assert.strictEqual(row.detailLines[1].text, '双方申报一致：微信用户 付 10 分 · 我 收 10 分');
  assert.ok(NOTE_RE.test(row.detailLines[2].text));
});

test('C-DL5 失效记录仍生成明细（尾注取存储态）+ 金额只用「分」', () => {
  const batch = {
    matchings: [
      { fromOpenid: 'B', toOpenid: 'A', amount: 5 },
      { fromOpenid: 'C', toOpenid: 'A', amount: 5 }
    ]
  };
  const nameOf = (oid) => ({ A: '我', B: '杨', C: '微信用户' }[oid] || '');
  const revoked = label.recordDetailLines(
    { type: 'unspecified', direction: 'credit', creatorOpenid: 'A', amount: 10, status: 'revoked', batchId: 'b1' },
    { batch, meOpenid: 'A', nameOf, timeText: '12:20' }
  );
  assert.strictEqual(revoked.length, 3, '撤回记录仍可展开核对');
  assert.deepStrictEqual(revoked[0], { label: '申报', text: '我 应收 10 分' });
  assert.strictEqual(revoked[1].label, '来源');
  assert.strictEqual(revoked[2].text, '12:20 · 已撤回', '失效记录尾注取存储态，不与标题行自相矛盾');

  const pay = label.recordDetailLines(
    { type: 'pay', status: 'effective', fromOpenid: 'B', toOpenid: 'C', amount: 10 },
    { meOpenid: 'A', nameOf, timeText: '12:20' }
  );
  assert.strictEqual(pay[2].text, '12:20 · 已生效');
  // 静态自查：明细里不出现货币符号与「元」，金额只用「分」
  const allText = revoked.concat(pay).map((l) => l.text).join(' ');
  assert.ok(!/[\u00A5$\u5143]/.test(allText), `明细出现货币符号/元：${allText}`);
  assert.ok(!/\$/.test(allText));
  // 无批次的不指定记录 / 非三类记录不产出明细
  assert.deepStrictEqual(label.recordDetailLines({ type: 'unspecified', direction: 'credit', creatorOpenid: 'A', amount: 1, status: 'effective' }, { meOpenid: 'A', nameOf }), []);
  assert.deepStrictEqual(label.recordDetailLines({ type: 'other', status: 'effective' }, { meOpenid: 'A', nameOf }), []);
});

test('C-DL6 WXML 静态守卫：遍历 detailLines + tone=note 分支 + 胶囊 + 底部操作区', () => {
  const tpl = fs.readFileSync(path.join(MP, 'components/record-item/record-item.wxml'), 'utf8');
  assert.ok(/wx:for="\{\{record\.detailLines\}\}"/.test(tpl), '展开区必须遍历 record.detailLines');
  assert.ok(/tone === 'note'/.test(tpl), '必须有 tone === \'note\' 分支断言');
  assert.ok(/rd-label/.test(tpl), '有 label 的行必须渲染胶囊 label');
  assert.ok(/rec-foot/.test(tpl), '撤回/处理/取消仍放在展开区底部');
  assert.ok(/record\.detailLines && record\.detailLines\.length/.test(tpl), '箭头/展开条件改用 detailLines');
  assert.ok(tpl.indexOf('record.details') < 0, 'WXML 不再引用旧字符串数组 details');
});

/* ── T43 ── */

const NAMES = { A: '雨', B: '杨', C: '微信用户' };
const nameOf = (oid) => NAMES[oid] || '';
const joinTexts = (lines) => lines.map((l) => l.text).join('｜');

test('C-DL7 指定收取·待确认（F1）：不出现「双方申报一致」，改「待 {付款人} 确认」', () => {
  const st = decorateWith((at) => [
    {
      _id: 'c2',
      type: 'charge',
      status: 'pending_confirm',
      creatorOpenid: 'A',
      fromOpenid: 'C',
      toOpenid: 'A',
      amount: 12,
      batchId: null,
      createdAt: at,
      seq: 1
    }
  ]);
  const row = rowById(st, 'c2');
  const all = joinTexts(row.detailLines);
  assert.ok(!/双方申报一致/.test(all), `待确认记录不得输出「双方申报一致」：${all}`);
  assert.deepStrictEqual(row.detailLines[0], { label: '指定', text: '微信用户 → 我 12 分' });
  assert.strictEqual(row.detailLines[1].text, '收款方已发起，待 微信用户 确认');
  assert.strictEqual(row.detailLines[1].tone, 'note');
  assert.ok(/^\d{2}:\d{2} · 待确认$/.test(row.detailLines[2].text), `尾注口径不符：${row.detailLines[2].text}`);
  // 我即付款人时用第二人称（「待你确认」），不出现「待 我 确认」这种别扭文案
  const mine = label.recordDetailLines(
    { type: 'charge', status: 'pending_confirm', fromOpenid: 'A', toOpenid: 'B', amount: 5 },
    { meOpenid: 'A', nameOf, timeText: '12:20' }
  );
  assert.strictEqual(mine[1].text, '收款方已发起，待你确认');
  assert.ok(!/双方申报一致/.test(joinTexts(mine)));
});

test('C-DL8 指定收取四态（F1）：仅已生效输出「双方申报一致」', () => {
  const base = { type: 'charge', fromOpenid: 'C', toOpenid: 'A', amount: 10 };
  const opts = { meOpenid: 'A', nameOf, timeText: '12:20' };
  const eff = label.recordDetailLines(Object.assign({}, base, { status: 'effective' }), opts);
  assert.strictEqual(eff.length, 3);
  assert.strictEqual(eff[1].text, '双方申报一致：微信用户 付 10 分 · 我 收 10 分');
  assert.strictEqual(eff[2].text, '12:20 · 已生效');
  const expect = { rejected: '已拒绝', cancelled: '已取消', revoked: '已撤回' };
  for (const [status, statusText] of Object.entries(expect)) {
    const lines = label.recordDetailLines(Object.assign({}, base, { status }), opts);
    const all = joinTexts(lines);
    assert.strictEqual(lines[0].label, '指定', `${status} 仍保留「指定」行`);
    assert.ok(!/一致/.test(all), `${status} 不得出现「申报一致」字样：${all}`);
    assert.strictEqual(lines[1].text, `该笔未生效（${statusText}）`);
    assert.strictEqual(lines[1].tone, 'note');
    assert.strictEqual(lines[2].text, `12:20 · ${statusText}`);
  }
  // 指定支付（付款方直接记账、写入即生效）保持原口径不变
  const pay = label.recordDetailLines(
    { type: 'pay', status: 'effective', fromOpenid: 'B', toOpenid: 'A', amount: 10 },
    opts
  );
  assert.strictEqual(pay[1].text, '双方申报一致：杨 付 10 分 · 我 收 10 分');
});

test('C-DL9 尾注统一 HH:mm（F2）：跨日记录尾注不带日期，metaText 保持现状', () => {
  const old = Date.now() - 2 * 86400000;
  const st = decorateWith(() => [
    { _id: 'p2', type: 'pay', status: 'effective', fromOpenid: 'B', toOpenid: 'A', amount: 8, batchId: null, createdAt: old, seq: 1 }
  ]);
  const row = rowById(st, 'p2');
  const last = row.detailLines[row.detailLines.length - 1];
  assert.ok(/^\d{2}:\d{2} · 已生效$/.test(last.text), `跨日尾注必须只含 HH:mm：${last.text}`);
  // 行标题第二行（metaText）不受改动影响：跨日仍补 MM-DD
  assert.ok(/^\d{2}-\d{2} \d{2}:\d{2} · 已生效$/.test(row.metaText), `metaText 应为跨日格式：${row.metaText}`);
  // 直接调用时传入带日期的时刻也归一为 HH:mm
  const lines = label.recordDetailLines(
    { type: 'charge', status: 'effective', fromOpenid: 'C', toOpenid: 'A', amount: 3 },
    { meOpenid: 'A', nameOf, timeText: '12-04 21:29' }
  );
  assert.strictEqual(lines[lines.length - 1].text, '21:29 · 已生效');
});

test('C-DL10 record-list.wxss 静态守卫（F6）：批次大胶囊底 + 圆角 + 内层反转 + 无写死色值', () => {
  const css = fs.readFileSync(path.join(MP, 'components/record-list/record-list.wxss'), 'utf8');
  const block = (css.match(/\.batch-body\s*\{[^}]*\}/) || [''])[0];
  assert.ok(/background:\s*var\(--bg\)/.test(block), `.batch-body 需用 --bg 浅底：${block}`);
  assert.ok(/border-radius:\s*var\(--radius-sm\)/.test(block), `.batch-body 需用 --radius-sm 大圆角：${block}`);
  assert.ok(/margin:\s*0 14rpx/.test(block) || /margin:[^;]*14rpx/.test(block), '左右需缩进 14rpx');
  // 内层反转：行级展开区 → --card；label 胶囊 → --bg
  assert.ok(
    /\.batch-body \.rec-details\s*\{[^}]*background:\s*var\(--card\)/.test(css),
    '必须反转行级展开区底色（否则融进大胶囊）'
  );
  assert.ok(/\.batch-body \.rd-label\s*\{[^}]*background:\s*var\(--bg\)/.test(css), '必须反转 label 胶囊底色');
  assert.ok(/\.theme-dark \.batch-body/.test(css), '深色主题需补描边区分');
  // 静态自查：新样式只用令牌（无写死 hex），且不出现货币符号 / 「元」
  assert.ok(!/#[0-9a-fA-F]{3,8}/.test(block), `新增样式出现写死色值：${block}`);
  assert.ok(!/[\u00A5$\u5143]/.test(css), '样式不得出现货币符号 / 「元」');
  // 组件内兜底：父组件选择器无法穿透组件边界，故 record-item 侧按 .rec-in-batch 再落一份同值规则
  const itemCss = fs.readFileSync(path.join(MP, 'components/record-item/record-item.wxss'), 'utf8');
  assert.ok(/\.rec-in-batch \.rec-details\s*\{[^}]*background:\s*var\(--card\)/.test(itemCss), '组件内需有反转兜底');
  assert.ok(/\.rec-in-batch \.rd-label\s*\{[^}]*background:\s*var\(--bg\)/.test(itemCss), '组件内 label 反转兜底');
  const tpl = fs.readFileSync(path.join(MP, 'components/record-item/record-item.wxml'), 'utf8');
  assert.ok(/record\.batchId \? 'rec-in-batch'/.test(tpl), '批内记录根节点需挂 rec-in-batch（batchId 只在批次体内渲染）');
  const list = fs.readFileSync(path.join(MP, 'components/record-list/record-list.wxml'), 'utf8');
  assert.ok(/class="batch-body"/.test(list), '批次展开区仍需 .batch-body 容器');
  assert.ok(/class="batch-foot"/.test(list), '「撤回本批」仍在大胶囊内（.batch-body 内部）');
});
