'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { installEnv, load } = require('../helpers/ui-env');

installEnv();
const cfg = load('components/record-list/record-list.js');

function harness() {
  const events = [];
  const inst = {
    recordOf: cfg.methods.recordOf,
    triggerEvent(name, detail) {
      events.push({ name, detail });
    }
  };
  return { inst, events };
}

test('P0-8 record-item 的 detail.record 能传到父级（撤回/处理/取消/明细）', () => {
  for (const [method, eventName] of [
    ['onRevoke', 'revoke'],
    ['onRespond', 'respond'],
    ['onCancel', 'cancelCharge'],
    ['onRecordTap', 'recordTap']
  ]) {
    const { inst, events } = harness();
    const record = { _id: 'rec_1', type: 'charge' };
    cfg.methods[method].call(inst, { detail: { record } });
    assert.strictEqual(events.length, 1, `${method} 应触发一个事件`);
    assert.strictEqual(events[0].name, eventName);
    assert.strictEqual(events[0].detail.record, record, `${method} 必须携带完整 record`);
  }
});

test('P0-8 批次行仍支持 data-record 兜底', () => {
  const { inst, events } = harness();
  const record = { _id: 'rec_2', type: 'unspecified' };
  cfg.methods.onRecordTap.call(inst, { currentTarget: { dataset: { record } } });
  assert.strictEqual(events[0].name, 'recordTap');
  assert.strictEqual(events[0].detail.record, record);
});
