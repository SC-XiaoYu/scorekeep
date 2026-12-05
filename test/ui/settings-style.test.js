/* S4 设置页字号 / 行样式静态校验（不渲染、不联网）
 * 覆盖：字号令牌地基（UI 方案 §4.3）、设置页字体令牌化、菜单行布局统一、隐私合规属性保留。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { installEnv, load, handlerNames, MP } = require('../helpers/ui-env');

installEnv();

const TOKENS = path.join(MP, 'styles/tokens.wxss');
const SET_WXSS = path.join(MP, 'pages/settings/settings.wxss');
const SET_WXML = path.join(MP, 'pages/settings/settings.wxml');

function read(file) {
  return fs.readFileSync(file, 'utf8');
}

function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, '');
}

/** 把 wxss 拆成 [{ selector, body }]（值为规则块，不含 @import 等无块语句） */
function cssBlocks(src) {
  const clean = stripComments(src);
  const blocks = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(clean))) blocks.push({ selector: m[1].trim(), body: m[2] });
  return blocks;
}

/** 从块 body 中取出自定义属性表 { '--fs-body': '27rpx' } */
function customProps(body) {
  const out = {};
  const re = /(--[a-z0-9-]+)\s*:\s*([^;]+);/g;
  let m;
  while ((m = re.exec(body))) out[m[1]] = m[2].trim();
  return out;
}

/* UI 方案 §4.3「字号 / 间距 / 圆角」的 rpx 阶梯（页面标题 50、房间号 52 等） */
const LADDER = [68, 52, 50, 44, 32, 30, 29, 27, 24, 22, 21];

const EXPECTED_TOKENS = {
  '--fs-hero': '68rpx',
  '--fs-room': '52rpx',
  '--fs-page-title': '50rpx',
  '--fs-countdown': '44rpx',
  '--fs-title': '32rpx',
  '--fs-amount': '30rpx',
  '--fs-btn': '29rpx',
  '--fs-body': '27rpx',
  '--fs-desc': '24rpx',
  '--fs-aux': '22rpx',
  '--fs-micro': '21rpx'
};

test('tokens.wxss 定义全部 --fs-* 字号令牌，且作用域为 page（不在 .theme-light/.theme-dark 块内）', () => {
  const blocks = cssBlocks(read(TOKENS));
  const fsBlocks = blocks.filter((b) => Object.keys(customProps(b.body)).some((k) => k.startsWith('--fs-')));

  assert.ok(fsBlocks.length > 0, 'tokens.wxss 未定义任何 --fs-* 令牌');

  for (const block of fsBlocks) {
    const selectors = block.selector.split(',').map((s) => s.trim());
    assert.ok(selectors.includes('page'), `字号令牌必须挂在 page 选择器上，实际为 ${block.selector}`);
    for (const sel of selectors) {
      assert.ok(
        !sel.includes('.theme-light') && !sel.includes('.theme-dark'),
        `字号令牌不得定义在主题覆盖块内（深色主题会丢失）：${block.selector}`
      );
    }
  }

  const defined = Object.assign({}, ...fsBlocks.map((b) => customProps(b.body)));
  for (const [key, value] of Object.entries(EXPECTED_TOKENS)) {
    assert.strictEqual(defined[key], value, `${key} 缺失或取值不是 ${value}`);
  }
});

test('字号令牌取值全部落在 UI 方案 §4.3 的 rpx 阶梯上', () => {
  const defined = Object.assign(
    {},
    ...cssBlocks(read(TOKENS))
      .filter((b) => Object.keys(customProps(b.body)).some((k) => k.startsWith('--fs-')))
      .map((b) => customProps(b.body))
  );
  for (const [key, value] of Object.entries(defined)) {
    const m = /^(\d+)rpx$/.exec(value);
    assert.ok(m, `${key} 取值必须带 rpx 单位：${value}`);
    assert.ok(LADDER.includes(Number(m[1])), `${key}=${value} 不在 §4.3 阶梯 [${LADDER.join('/')}] 上`);
  }
});

test('settings.wxss 不再有数字 rpx 字号字面量（全部走 --fs-* 令牌）', () => {
  const src = stripComments(read(SET_WXSS));
  const literal = src.match(/font-size\s*:\s*\d+rpx/g) || [];
  assert.deepStrictEqual(literal, [], `仍有硬编码字号：${literal.join(', ')}`);
});

test('settings.wxss 引用的 --fs-* 令牌都已在 tokens.wxss 定义（防拼写漂移）', () => {
  const src = stripComments(read(SET_WXSS));
  const used = new Set();
  const re = /var\(\s*(--fs-[a-z0-9-]+)\s*\)/g;
  let m;
  while ((m = re.exec(src))) used.add(m[1]);
  assert.ok(used.size > 0, 'settings.wxss 未使用任何字号令牌');
  const known = Object.keys(EXPECTED_TOKENS);
  for (const key of used) assert.ok(known.includes(key), `引用了未定义的令牌 ${key}`);
});

test('settings.wxml 的菜单行统一使用 .menu-row，无 contact-btn / list-row 残留', () => {
  const wxml = read(SET_WXML);

  assert.ok(!/\bcontact-btn\b/.test(wxml), '仍残留 contact-btn（会与 menu-row 双布局并存）');
  assert.ok(!/\blist-row\b/.test(wxml), '仍残留 list-row（箭头贴文字的老问题）');

  const menuRows = (wxml.match(/class="menu-row[^"]*"/g) || []);
  assert.strictEqual(menuRows.length, 6, `菜单行应统一为 6 行，实际 ${menuRows.length} 行`);
  for (const cls of menuRows) {
    assert.ok(/^class="menu-row(?: [a-z-]+)?"$/.test(cls), `菜单行类名不统一：${cls}`);
  }

  // 6 行菜单 = 4 个带箭头行（隐私/须知/反馈/关于）+ 无箭头的「清除缓存」+ 反馈地址提示行
  assert.strictEqual((wxml.match(/class="arrow"/g) || []).length, 4, '带箭头菜单行应为 4 行');

  // 点击态保留（提示行原本就无 hover，不计入）
  assert.strictEqual((wxml.match(/hover-class="row-hover"/g) || []).length, 5, '菜单行 hover-class 数量不符');

  // 顺手修掉的同行写法不得回归
  assert.ok(!/<\/view>[ \t]+</.test(wxml), 'WXML 仍有两个标签挤在同一行的写法');
});

test('隐私合规与联系方式保留：open-type="openPrivacyContract" / open-type="contact"', () => {
  const wxml = read(SET_WXML);
  assert.ok(
    /<button class="menu-row" open-type="openPrivacyContract" hover-class="row-hover">/.test(wxml),
    '隐私保护指引按钮的 open-type 或其行类被改动'
  );
  assert.ok(
    /<button class="menu-row" open-type="contact" hover-class="row-hover">/.test(wxml),
    '意见反馈按钮的 open-type 或其行类被改动'
  );
});

test('settings.wxml 的 bindtap/bindchange handler 均已在 settings.js 中定义（防重命名回归）', () => {
  const wxmlPath = SET_WXML;
  const cfg = load('pages/settings/settings.js');
  const missing = [];
  for (const [name, evt] of handlerNames(wxmlPath)) {
    if (typeof cfg[name] !== 'function') missing.push(`${evt} -> ${name}`);
  }
  assert.deepStrictEqual(missing, [], `事件处理函数缺失：${missing.join(', ')}`);

  // S4 明确不允许改名的 handler 名单
  for (const name of [
    'setTheme',
    'toggleConfirm',
    'toggleHideInvalid',
    'toggleInvalidType',
    'openNotice',
    'goAbout',
    'copyEmail',
    'clearCache',
    'onClearConfirm',
    'onClearCancel',
    'onBack'
  ]) {
    assert.strictEqual(typeof cfg[name], 'function', `settings.${name} 缺失或被改名`);
  }
});

test('settings.wxss 行布局规则与扁平观感：无硬编码色值、行盒模型统一', () => {
  const src = stripComments(read(SET_WXSS));

  const hex = src.match(/#[0-9a-fA-F]{3,8}\b/g) || [];
  const rgb = src.match(/\brgba?\(/g) || [];
  assert.deepStrictEqual(hex, [], `出现硬编码色值：${hex.join(', ')}`);
  assert.deepStrictEqual(rgb, [], '出现硬编码 rgb/rgba 色值，应使用 var(--*) 令牌');

  // .set-row 与 .menu-row 共用同一套行盒模型
  assert.ok(
    /\.set-row\s*,\s*\.menu-row\s*\{[^}]*display:\s*flex[^}]*align-items:\s*center[^}]*justify-content:\s*space-between[^}]*min-height:\s*108rpx/s.test(
      src
    ),
    '.set-row/.menu-row 未共用 flex + space-between + 108rpx 行高的统一盒模型'
  );

  // 标签吃掉剩余宽度（箭头才能右对齐），且只在行内作用，避免影响开关行
  assert.ok(
    /\.set-row\s*>\s*\.set-label\s*,\s*\.menu-row\s*>\s*\.set-label\s*\{[^}]*flex:\s*1[^}]*min-width:\s*0/s.test(src),
    '.set-label 缺少 flex:1 / min-width:0 的行内作用域规则'
  );

  // button 归一化后仍保留可点击能力（沿用 ::after 去边框 + hover-class）
  assert.ok(/\.menu-row::after\s*\{[^}]*border:\s*none/s.test(src), 'button 默认边框未清除');
});
