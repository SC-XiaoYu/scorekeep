/* T57 结算结果文案接线静态断言（不渲染、不联网）
 * 覆盖：房间结算 banner / 结算确认预览不再出现「应收合计 = 应付合计」，
 *       WXML 渲染当前用户收入/支出/净额新字段。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOM_JS = path.join(__dirname, '../../miniprogram/pages/room/room.js');
const ROOM_WXML = path.join(__dirname, '../../miniprogram/pages/room/room.wxml');

function read(file) {
  return fs.readFileSync(file, 'utf8');
}

test('room.js 不再包含「应收合计」字面量（结算 banner 与结算确认预览都已换口径）', () => {
  const src = read(ROOM_JS);
  assert.ok(src.indexOf('应收合计') === -1, 'room.js 仍残留「应收合计」');
  assert.ok(src.indexOf('应付合计') === -1, 'room.js 仍残留「应付合计」');
  assert.ok(src.indexOf('净分合计 0') === -1, 'room.js 仍残留房间总额校验「净分合计 0」');
  assert.ok(src.indexOf('resultFlowText') >= 0, 'room.js 未接 resultFlowText');
  assert.ok(src.indexOf('resultTotalsText') === -1, 'room.js 仍残留旧字段 resultTotalsText');
});

test('room.wxml 结算 banner 渲染当前用户收入/支出/净额字段', () => {
  const src = read(ROOM_WXML);
  assert.ok(src.indexOf('{{resultFlowText}}') >= 0, 'wxml 未渲染 resultFlowText');
  assert.ok(src.indexOf('{{resultTotalsText}}') === -1, 'wxml 仍渲染旧字段 resultTotalsText');
});
