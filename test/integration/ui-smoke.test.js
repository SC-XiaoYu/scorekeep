'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { installEnv, load, handlerNames, MP } = require('../helpers/ui-env');

installEnv();

function pageFiles() {
  const app = JSON.parse(fs.readFileSync(path.join(MP, 'app.json'), 'utf8'));
  return app.pages.map((p) => p.replace('pages/', 'pages/'));
}

test('app.json 中每个页面都能被加载并定义 data', () => {
  for (const page of pageFiles()) {
    const cfg = load(`${page}.js`);
    assert.ok(cfg, `${page} 未调用 Page()`);
    assert.strictEqual(typeof cfg.data, 'object', `${page} 缺少 data`);
  }
});

test('页面 WXML 的事件处理函数均已在 JS 中定义', () => {
  const errors = [];
  for (const page of pageFiles()) {
    const cfg = load(`${page}.js`);
    const wxml = path.join(MP, `${page}.wxml`);
    for (const [name, evt] of handlerNames(wxml)) {
      if (typeof cfg[name] !== 'function') errors.push(`${page}.wxml ${evt} -> ${name} 未定义`);
    }
  }
  assert.deepStrictEqual(errors, []);
});

test('组件都能加载，且 WXML 事件绑定到 methods', () => {
  const dir = path.join(MP, 'components');
  const errors = [];
  for (const name of fs.readdirSync(dir)) {
    const js = path.join(dir, name, `${name}.js`);
    const wxml = path.join(dir, name, `${name}.wxml`);
    if (!fs.existsSync(js) || !fs.existsSync(wxml)) continue;
    const cfg = load(`components/${name}/${name}.js`);
    assert.ok(cfg, `${name} 未调用 Component()`);
    assert.ok(cfg.methods, `${name} 缺少 methods`);
    for (const [handler, evt] of handlerNames(wxml)) {
      if (typeof cfg.methods[handler] !== 'function') errors.push(`${name}.wxml ${evt} -> ${handler} 未定义`);
    }
  }
  assert.deepStrictEqual(errors, []);
});

test('关键页面暴露的核心方法存在（防重命名回归）', () => {
  const room = load('pages/room/room.js');
  for (const m of [
    'openRecord',
    'onPlayerTap',
    'submitRecord',
    'openSettle',
    'submitSettle',
    'onNoWin',
    'onReinput',
    'onReconcileNow',
    'requestRevokeRecord',
    'onDissolve',
    'exitRoom',
    'loadResult',
    'onShareAppMessage'
  ]) {
    assert.strictEqual(typeof room[m], 'function', `room.${m} 缺失`);
  }
  const store = require('../../miniprogram/services/room-store');
  for (const m of ['init', 'refresh', 'destroy', 'subscribe', 'setOnlyMine', 'loadMore']) {
    assert.strictEqual(typeof store[m], 'function', `room-store.${m} 缺失`);
  }
});
