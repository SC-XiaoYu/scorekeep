'use strict';
/* S2：撤回文案三段式（label.revokeCopy）+ 页面接线静态守卫
 * C-RC1 三段式引用 unitAt/unitAmount/affected；C-RC2 存量缺字段回退 unitLabel；
 * C-RC3 金额只给整数「分」；C-RC4 进度随 approvedOpenids 变化；C-RC5 发起模式/接线
 */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const label = require('../../packages/core/src/label');

const T12 = Date.parse('2026-12-04T12:00:00+08:00');
const T16 = Date.parse('2026-12-04T16:00:00+08:00');

/** rooms.pending.revoke 的真实形态（S1 后端字段）+ 发起人昵称注入 */
function pendingRevoke(over) {
  return Object.assign(
    {
      requestId: 'rev1',
      initiatorOpenid: 'A',
      initiatorName: '小A',
      targetType: 'batch',
      targetIds: ['u1', 'u2', 'u3'],
      unitLabel: '本次对账 · 3 笔 · 12:00 · 合计 30 分',
      unitAt: T12,
      unitAmount: 30,
      affected: [
        { openid: 'A', delta: 30 },
        { openid: 'B', delta: -20 },
        { openid: 'C', delta: -10 }
      ],
      requiredOpenids: ['B', 'C'],
      approvedOpenids: []
    },
    over
  );
}

test('C-RC1 三段式：对象行引用 unitAt，汇总行引用 targetIds/unitAmount/affected', () => {
  const view = label.revokeCopy(pendingRevoke(), { now: T16 });
  assert.strictEqual(view.fallback, false, '结构化字段齐全时不得走回退');

  // 第一段：发起人 + 类型文案 + 对账时间（unitAt 毫秒 → 上海 HH:mm）
  assert.strictEqual(view.intro, '小A 申请撤回 本批对账（12:00）');
  // 第二段：笔数 = targetIds.length，合计 = unitAmount，人数 = affected.length
  assert.strictEqual(view.summary, '共 3 笔 · 合计 30 分 · 影响 3 人');
  // 第三段：确认进度
  assert.strictEqual(view.progress, '已同意 0/2，是否同意？');
  // 弹窗主文案 = 前两段（进度放 subContent），text = 三行完整文案
  assert.strictEqual(view.contentText, `${view.intro}\n${view.summary}`);
  assert.strictEqual(view.text, [view.intro, view.summary, view.progress].join('\n'));

  // 三个字段各自驱动文案：任一变化都要反映到文案上
  const widened = label.revokeCopy(pendingRevoke({ unitAmount: 45, affected: [{ openid: 'A', delta: 45 }], targetIds: ['u1'] }), {
    now: T16
  });
  assert.strictEqual(widened.summary, '共 1 笔 · 合计 45 分 · 影响 1 人');

  // unitAt 换到次日的同一时刻 → 时间补 MM-DD（跨日口径由 time.recordTimeText 负责）
  const nextDay = label.revokeCopy(pendingRevoke({ unitAt: T12 + 86400000 }), { now: T16 });
  assert.strictEqual(nextDay.intro, '小A 申请撤回 本批对账（12-05 12:00）');
  assert.strictEqual(nextDay.summary, '共 3 笔 · 合计 30 分 · 影响 3 人', '改时间不应改动汇总行');

  // 单笔：类型文案优先取 unitLabel 首段（旧字段的兼容价值）
  const single = label.revokeCopy(
    pendingRevoke({
      targetType: 'record',
      targetIds: ['r1'],
      unitLabel: '指定支付 · 12:00 · 10 分',
      unitAt: T12,
      unitAmount: 10,
      affected: [
        { openid: 'A', delta: 10 },
        { openid: 'B', delta: -10 }
      ]
    }),
    { now: T16 }
  );
  assert.strictEqual(single.intro, '小A 申请撤回 指定支付（12:00）');
  assert.strictEqual(single.summary, '共 1 笔 · 合计 10 分 · 影响 2 人');
});

test('C-RC2 存量 pending 缺 unitAt/unitAmount/affected/targetIds 任一：回退 unitLabel 且无 undefined/NaN', () => {
  const cases = [
    { unitAt: undefined },
    { unitAmount: undefined },
    { affected: undefined },
    { affected: [] },
    { targetIds: undefined },
    { targetIds: [] },
    { unitAt: 0 },
    { unitAmount: 'abc' },
    { unitAmount: -1 }
  ];
  for (const over of cases) {
    const view = label.revokeCopy(pendingRevoke(over), { now: T16 });
    assert.strictEqual(view.fallback, true, `${JSON.stringify(over)} 应回退到 unitLabel 文案`);
    assert.strictEqual(
      view.text,
      '小A 申请撤回「本次对账 · 3 笔 · 12:00 · 合计 30 分」，是否同意？',
      `${JSON.stringify(over)} 回退文案应保留原 unitLabel`
    );
    assert.ok(!/undefined|NaN|null/.test(view.text), `${JSON.stringify(over)} 不得出现 undefined/NaN`);
    assert.strictEqual(view.progress, '', '回退时进度由旧文案自行承载，不留空段');
    assert.strictEqual(view.contentText, view.text);
  }

  // 老数据连 unitLabel 都没有（极端）：仍不得输出 undefined/NaN
  const empty = label.revokeCopy({ initiatorName: '小A', targetType: 'batch' }, { now: T16 });
  assert.strictEqual(empty.fallback, true);
  assert.ok(!/undefined|NaN|null/.test(empty.text), `极端空数据文案异常：${empty.text}`);
  assert.ok(empty.text.length > 0, '空数据也必须给出可读文案');
});

test('C-RC3 金额只以整数「分」表达：不出现 ¥ / $ / 元（含发起、确认、存量回退三场景）', () => {
  const scenes = [
    label.revokeCopy(pendingRevoke(), { now: T16 }),
    label.revokeCopy(pendingRevoke({ unitAt: undefined, unitAmount: undefined, affected: undefined }), { now: T16 }),
    label.revokeCopy(
      {
        typeText: '这笔计分',
        targetType: 'record',
        targetIds: ['r1'],
        unitAt: T12,
        unitAmount: 10,
        affected: [
          { openid: 'A', delta: 10 },
          { openid: 'B', delta: -10 }
        ]
      },
      { now: T16 }
    )
  ];
  for (const view of scenes) {
    assert.ok(!/[¥$]/.test(view.text), `不得出现货币符号：${view.text}`);
    assert.ok(!/元/.test(view.text), `不得出现「元」：${view.text}`);
    if (view.summary) {
      assert.ok(/^共 \d+ 笔 · 合计 \d+ 分 · 影响 \d+ 人$/.test(view.summary), `汇总行格式固定：${view.summary}`);
      assert.ok(!/\d+\.\d+/.test(view.summary), `金额必须是整数分：${view.summary}`);
    }
  }
});

test('C-RC4 进度文案随 approvedOpenids 变化（requiredOpenids 由后端判定，不在此计算）', () => {
  const at0 = label.revokeCopy(pendingRevoke({ approvedOpenids: [] }), { now: T16 });
  const at1 = label.revokeCopy(pendingRevoke({ approvedOpenids: ['B'] }), { now: T16 });
  const at2 = label.revokeCopy(pendingRevoke({ approvedOpenids: ['B', 'C'] }), { now: T16 });
  const noRequired = label.revokeCopy(pendingRevoke({ requiredOpenids: [], approvedOpenids: [] }), { now: T16 });

  assert.strictEqual(at0.progress, '已同意 0/2，是否同意？');
  assert.strictEqual(at1.progress, '已同意 1/2，是否同意？');
  assert.strictEqual(at2.progress, '已同意 2/2，是否同意？');
  assert.strictEqual(noRequired.progress, '是否同意？', '无确认对象（自动通过）时不给进度');
  // 进度变化不影响前两段
  assert.strictEqual(at1.contentText, at0.contentText);
  assert.strictEqual(at2.text.split('\n')[0], at0.text.split('\n')[0]);
});

test('C-RC5 发起模式（无发起人昵称）+ 页面接线静态守卫', () => {
  const view = label.revokeCopy(
    {
      typeText: '本批对账',
      targetType: 'batch',
      targetIds: ['u1', 'u2', 'u3'],
      unitAmount: 30,
      affected: [
        { openid: 'A', delta: 30 },
        { openid: 'B', delta: -20 },
        { openid: 'C', delta: -10 }
      ]
    },
    { timeText: '12:00', now: T16 }
  );
  assert.strictEqual(view.intro, '本批对账（12:00）', '发起确认无「申请撤回」主语');
  assert.strictEqual(view.summary, '共 3 笔 · 合计 30 分 · 影响 3 人');
  assert.strictEqual(view.progress, '是否同意？');

  // 页面必须复用同一纯函数（文案逻辑不得散落在页面里）
  const root = path.resolve(__dirname, '../..');
  const roomJs = fs.readFileSync(path.join(root, 'miniprogram/pages/room/room.js'), 'utf8');
  assert.ok(roomJs.indexOf('label.revokeCopy(') >= 0, 'room.js 需复用 label.revokeCopy');
  assert.ok(roomJs.indexOf('申请撤回「') < 0, 'room.js 不应再内联拼接撤回文案');
  const roomWxml = fs.readFileSync(path.join(root, 'miniprogram/pages/room/room.wxml'), 'utf8');
  assert.ok(roomWxml.indexOf('sub-content="{{revokeRespondSubText}}"') >= 0, '撤回确认弹窗需绑定进度行');
  assert.ok(roomWxml.indexOf('sub-content="{{actionConfirmSubText}}"') >= 0, '发起撤回弹窗需绑定副文案');
});
