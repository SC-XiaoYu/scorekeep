'use strict';
/* T16 修复锁（必改 2）：撤回金额三种展示口径必须一致
 * ① 后端 pending.revoke.unitAmount ② revoke.request 响应体 unitAmount ③ 发起侧弹窗 + 成功 toast
 * 口径 = max(Σ正回退量, Σ|负回退量|)；单笔自报 credit 100 → 三者都是 100（改造前 ①② 为 0）。
 * 单笔「不指定收付」在真实链路里只可能来自退化单元（账平批次的记录），故此处用与
 * actions/revoke.js:unitViewOf 完全相同的调用（label.revokeUnitLabel）代表后端口径，
 * 并用静态守卫锁定 revoke.request 的响应体与 pending.revoke 同源。
 */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { installEnv, load } = require('../helpers/ui-env');

installEnv();

const label = require('../../packages/core/src/label');
const roomPage = load('pages/room/room.js');

const T12 = Date.parse('2026-12-04T12:00:00+08:00');
const ROOT = path.resolve(__dirname, '../..');

/** 发起侧页面实例：继承 room 页全部方法，只替换 data / 身份字段（同 batch-ui 的实例化方式） */
function pageCtx(groups) {
  return Object.assign({}, roomPage, {
    data: { groups: groups || [] },
    _meOpenid: 'A',
    _members: [{ openid: 'C', nickName: '小C' }],
    setData(patch) {
      Object.assign(this.data, patch);
    }
  });
}

test('金额三口径一致（单笔 credit 100）：后端 unitAmount = 响应体 = 发起侧弹窗/toast', () => {
  const creditRecord = {
    _id: 'u1',
    seq: 1,
    type: 'unspecified',
    direction: 'credit',
    creatorOpenid: 'C',
    fromOpenid: null,
    toOpenid: null,
    amount: 100,
    status: 'effective',
    batchId: null,
    effectiveAt: T12,
    createdAt: T12
  };
  // 后端单元：latestUnit 的 record 形态（单笔自报，不属于任何批次）
  const unit = { type: 'record', batchId: null, recordIds: ['u1'], records: [creditRecord], unitSeq: 1 };

  // ① 后端 unitView（actions/revoke.js:unitViewOf 的同一调用，pending.revoke.unitAmount 与响应体均取此值）
  const backendView = label.revokeUnitLabel(unit, { batch: null });
  assert.strictEqual(backendView.unitAmount, 100, '后端 unitAmount 不得为 0');
  assert.strictEqual(backendView.text, '不指定收付 · 12:00 · 100 分');

  // ③ 发起侧：撤回二次确认弹窗入参 + 成功 toast
  const ctx = pageCtx();
  const { input, timeText } = roomPage.revokeConfirmInput.call(ctx, 'record', Object.assign({}, creditRecord, {
    mainText: '小C 收 100 分'
  }));
  assert.strictEqual(input.unitAmount, 100, '发起侧弹窗金额不得与后端不一致（record.amount 口径）');
  const confirmCopy = label.revokeCopy(input, { timeText });
  assert.strictEqual(confirmCopy.amount, 100);
  assert.ok(confirmCopy.summary.indexOf('合计 100 分') >= 0, `发起侧弹窗金额错误：${confirmCopy.summary}`);

  const toastText = roomPage.revokeToastText.call(
    ctx,
    {
      revokeId: 'rev1',
      requiredOpenids: ['A'],
      unitLabel: backendView.text,
      unitAt: backendView.unitAt,
      unitAmount: backendView.unitAmount,
      affected: [{ openid: 'C', delta: -100 }],
      autoPassed: false
    },
    input
  );
  assert.ok(toastText.indexOf('合计 100 分') >= 0, `toast 不能把 100 覆盖成 0：${toastText}`);

  // ② 响应体与 pending.revoke 同源（同一 unitView 派生），静态守卫防止再次分叉
  const actionSrc = fs.readFileSync(path.join(ROOT, 'cloudfunctions/app-api/actions/revoke.js'), 'utf8');
  const hits = actionSrc.match(/unitAmount:\s*unitView\.unitAmount/g) || [];
  assert.strictEqual(hits.length, 2, 'pending.revoke.unitAmount 与响应体 unitAmount 必须都取 unitView（同源）');

  // ④ 对方弹窗（pending.revoke → revokeCopy）：同一 unitAmount 的两段式摘要
  const respondCopy = label.revokeCopy({
    initiatorName: '小C',
    typeText: '这笔计分',
    targetType: 'record',
    targetIds: ['u1'],
    unitAt: backendView.unitAt,
    unitAmount: backendView.unitAmount,
    affected: [{ openid: 'C', delta: -100 }],
    requiredOpenids: ['A'],
    approvedOpenids: [],
    unitLabel: backendView.text
  });
  assert.strictEqual(respondCopy.amount, 100);
  assert.ok(respondCopy.summary.indexOf('合计 100 分') >= 0, `对方弹窗金额错误：${respondCopy.summary}`);
});

test('金额三口径一致（账平批次 30）：max(Σ正, Σ|负|) 不改变批次既有金额', () => {
  const records = [
    { _id: 'u1', seq: 1, type: 'unspecified', direction: 'credit', creatorOpenid: 'A', amount: 30, status: 'effective', batchId: 'b1', effectiveAt: T12 },
    { _id: 'u2', seq: 2, type: 'unspecified', direction: 'debit', creatorOpenid: 'B', amount: 20, status: 'effective', batchId: 'b1', effectiveAt: T12 },
    { _id: 'u3', seq: 3, type: 'unspecified', direction: 'debit', creatorOpenid: 'C', amount: 10, status: 'effective', batchId: 'b1', effectiveAt: T12 }
  ];
  const batch = { _id: 'b1', status: 'balanced', creditTotal: 30, debitTotal: 30, closedAt: T12, createdAt: T12 };
  const unit = { type: 'batch', batchId: 'b1', recordIds: ['u1', 'u2', 'u3'], records, unitSeq: 3 };
  const view = label.revokeUnitLabel(unit, { batch });
  assert.strictEqual(view.unitAmount, 30);
  assert.strictEqual(view.unitAmount, batch.creditTotal, '整批金额仍等于批次 creditTotal');

  const ctx = pageCtx([
    { type: 'batch', batchId: 'b1', creditTotal: 30, records, timeText: '12:00' }
  ]);
  const { input, timeText } = roomPage.revokeConfirmInput.call(ctx, 'batch', 'b1');
  assert.strictEqual(input.unitAmount, 30, '发起侧整批金额取 creditTotal，与后端一致');
  const copy = label.revokeCopy(input, { timeText });
  assert.strictEqual(copy.amount, 30);
  const toast = roomPage.revokeToastText.call(
    ctx,
    { unitAt: view.unitAt, unitAmount: view.unitAmount, affected: [{ openid: 'A', delta: -30 }], autoPassed: false },
    input
  );
  assert.ok(toast.indexOf('合计 30 分') >= 0, `整批 toast 金额错误：${toast}`);
});
