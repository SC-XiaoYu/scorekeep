'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { installEnv, load } = require('../helpers/ui-env');

installEnv();

const cfg = load('pages/room/room.js');

function makeInstance(overrides) {
  const data = JSON.parse(JSON.stringify(cfg.data));
  Object.assign(data, {
    roomId: 'r1',
    room: { status: 'playing', code: '123456' },
    permissions: { canRecord: true },
    members: [
      {
        openid: 'A',
        nickName: '阿泰',
        state: 'active',
        isMe: true,
        avatarColor: '#1E8A63',
        avatarText: '阿',
        avatarFileID: ''
      },
      {
        openid: 'B',
        nickName: '小满',
        state: 'active',
        isMe: false,
        avatarColor: '#3B7EA1',
        avatarText: '小',
        avatarFileID: ''
      }
    ]
  });
  Object.assign(data, overrides || {});
  const inst = {
    data,
    _meOpenid: 'A',
    setData(patch, cb) {
      Object.assign(this.data, patch);
      if (cb) cb();
    },
    nameOf(openid) {
      const m = (this.data.members || []).find((x) => x.openid === openid);
      return openid === this._meOpenid ? '我' : m ? m.nickName : '玩家';
    },
    updatePreview: cfg.updatePreview,
    onPlayerTap: cfg.onPlayerTap,
    setRecordMode: cfg.setRecordMode
  };
  return inst;
}

test('C-05 头像快捷记账：点他人头像锁定对象，默认我支出', async () => {
  const inst = makeInstance();
  await cfg.onPlayerTap.call(inst, { detail: { openid: 'B', left: false } });
  assert.strictEqual(inst.data.recordVisible, true);
  assert.strictEqual(inst.data.recordQuick, true);
  assert.strictEqual(inst.data.recordQuickTarget, 'B');
  assert.strictEqual(inst.data.recordQuickName, '小满');
  assert.strictEqual(inst.data.recordMode, 'pay');
  assert.strictEqual(inst.data.recordTarget, 'B');
  assert.strictEqual(inst.data.recordPreview, '我 付 小满 0 分 · 提交即生效');
  await new Promise((r) => setTimeout(r, 360));
  assert.strictEqual(inst.data.recordFocus, true, '金额输入应自动聚焦');
});

test('C-05 快捷入口可切「我收取」，且不允许切到不指定收付', async () => {
  const inst = makeInstance();
  await cfg.onPlayerTap.call(inst, { detail: { openid: 'B' } });
  cfg.setRecordMode.call(inst, { currentTarget: { dataset: { mode: 'charge' } } });
  assert.strictEqual(inst.data.recordMode, 'charge');
  assert.strictEqual(inst.data.recordTarget, 'B', '对象必须保持锁定');
  assert.strictEqual(inst.data.recordPreview, '我 收 小满 0 分 · 等待对方确认');

  cfg.setRecordMode.call(inst, { currentTarget: { dataset: { mode: 'unspecified' } } });
  assert.strictEqual(inst.data.recordMode, 'charge', '快捷模式隐藏且禁止不指定收付');
});

test('C-05 自己头像进我的；已离场与只读态不可记账', async () => {
  const inst = makeInstance();
  global.__lastNavigate = '';
  await cfg.onPlayerTap.call(inst, { detail: { openid: 'A' } });
  assert.strictEqual(global.__lastNavigate, '/pages/me/me');
  assert.strictEqual(inst.data.recordVisible, false);

  const leftInst = makeInstance({
    members: [{ openid: 'B', nickName: '小满', state: 'left', isLeave: true }]
  });
  await cfg.onPlayerTap.call(leftInst, { detail: { openid: 'B', left: true } });
  assert.strictEqual(leftInst.data.recordVisible, false, '已离场不可记账');

  const settledInst = makeInstance({ room: { status: 'settled', code: '123456' } });
  await cfg.onPlayerTap.call(settledInst, { detail: { openid: 'B' } });
  assert.strictEqual(settledInst.data.recordVisible, false, '已结算不可记账');

  const settlingInst = makeInstance({ room: { status: 'settling', code: '123456' } });
  await cfg.onPlayerTap.call(settlingInst, { detail: { openid: 'B' } });
  assert.strictEqual(settlingInst.data.recordVisible, false, '结算中不可记账');
});
