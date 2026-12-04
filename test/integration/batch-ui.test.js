'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { installEnv, load } = require('../helpers/ui-env');

installEnv();
const room = load('pages/room/room.js');

function ctx(me, batch) {
  return {
    data: { activeBatch: batch, recordVisible: false },
    _meOpenid: me,
    setData(patch) {
      Object.assign(this.data, patch);
    },
    updatePreview() {
      this.previewed = true;
    }
  };
}

test('不指定收付：他人输入默认取发起人的反方向', () => {
  const inst = ctx('B', {
    batchId: 'b1',
    initiatorOpenid: 'A',
    entries: [{ openid: 'A', direction: 'debit', amount: 10 }]
  });
  room.openEditBatch.call(inst);
  assert.strictEqual(inst.data.recordVisible, true);
  assert.strictEqual(inst.data.recordMode, 'unspecified');
  assert.strictEqual(inst.data.recordDirection, 'credit');
  assert.strictEqual(inst.data.recordAmount, 0);
  assert.strictEqual(inst.data.recordEditId, '');
});

test('不指定收付：发起人应付 → 他人默认应收；发起人应收 → 他人默认应付', () => {
  for (const [dir, expected] of [['debit', 'credit'], ['credit', 'debit']]) {
    const inst = ctx('B', {
      batchId: 'b2',
      initiatorOpenid: 'A',
      entries: [{ openid: 'A', direction: dir, amount: 5 }]
    });
    room.openEditBatch.call(inst);
    assert.strictEqual(inst.data.recordDirection, expected);
  }
});

test('不指定收付：本人已有输入时打开修改态，保留方向与金额', () => {
  const inst = ctx('B', {
    batchId: 'b3',
    initiatorOpenid: 'A',
    entries: [
      { openid: 'A', direction: 'credit', amount: 10 },
      { openid: 'B', direction: 'debit', amount: 6, recordId: 'rec_b' }
    ]
  });
  room.openEditBatch.call(inst);
  assert.strictEqual(inst.data.recordDirection, 'debit');
  assert.strictEqual(inst.data.recordAmount, 6);
  assert.strictEqual(inst.data.recordEditId, 'rec_b');
});

test('不指定收付：超时可以程序化关闭确认框并取消提交', async () => {
  const inst = {
    data: { recordConfirmVisible: false, recordConfirmText: '' },
    finishRecordConfirm: room.finishRecordConfirm,
    setData(patch) {
      Object.assign(this.data, patch);
    }
  };
  inst._recordConfirmResolve = null;
  const pending = room.askRecordConfirm.call(inst, '确认本次应收 10 分？');
  assert.strictEqual(inst.data.recordConfirmVisible, true);
  room.closeRecordConfirm.call(inst);
  assert.strictEqual(inst.data.recordConfirmVisible, false);
  assert.strictEqual(await pending, false);
});
test('对账明细：包含时间与谁付给谁', () => {
  const inst = {
    data: {},
    nameOf(openid) {
      return { A: '阿泰', B: '小满' }[openid] || '玩家';
    },
    setData(patch) {
      Object.assign(this.data, patch);
    }
  };
  room.showBatchDetail.call(inst, {
    title: '本次对账 · 账平',
    timeText: '01:35',
    creditTotal: 10,
    debitTotal: 10,
    matchings: [{ fromOpenid: 'A', toOpenid: 'B', amount: 10 }],
    records: []
  });
  assert.strictEqual(inst.data.batchDetailVisible, true);
  assert.ok(inst.data.batchDetailText.includes('时间：01:35'));
  assert.ok(inst.data.batchDetailText.includes('阿泰 付 小满 10 分'));
});