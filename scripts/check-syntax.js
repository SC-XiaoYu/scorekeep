#!/usr/bin/env node
/* 轻量语法/结构校验（零依赖）：
 *   - .js 用 vm 编译（不执行）
 *   - .json 解析
 *   - .wxml 标签配对
 *   - app.json 页面与 usingComponents 路径存在性
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const MP = path.join(ROOT, 'miniprogram');
const SKIP = new Set(['node_modules', '.git', 'miniprogram_npm', 'coverage']);
const errors = [];
let jsCount = 0;
let jsonCount = 0;
let wxmlCount = 0;
let wxssCount = 0;

function walk(dir, onFile) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, onFile);
    else onFile(full);
  }
}

function checkJs(file) {
  jsCount += 1;
  const src = fs.readFileSync(file, 'utf8');
  try {
    new vm.Script(src, { filename: file });
  } catch (e) {
    errors.push(`${path.relative(ROOT, file)}: ${e.message}`);
  }
}

function checkJson(file) {
  jsonCount += 1;
  try {
    JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    errors.push(`${path.relative(ROOT, file)}: ${e.message}`);
  }
}

function checkWxss(file) {
  wxssCount += 1;
  const src = fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  let depth = 0;
  for (const ch of src) {
    if (ch === '{') depth += 1;
    else if (ch === '}') depth -= 1;
    if (depth < 0) break;
  }
  if (depth !== 0) errors.push(`${path.relative(ROOT, file)}: 大括号不配对（${depth}）`);
  const imp = /@import\s+['"]([^'"]+)['"]/g;
  let m;
  while ((m = imp.exec(src))) {
    const target = path.resolve(path.dirname(file), m[1]);
    if (!fs.existsSync(target)) errors.push(`${path.relative(ROOT, file)}: @import 不存在 ${m[1]}`);
  }
}

function checkWxml(file) {
  wxmlCount += 1;
  const src = fs.readFileSync(file, 'utf8').replace(/<!--[\s\S]*?-->/g, '');
  const stack = [];
  const re = /<\/?([a-zA-Z0-9-]+)([^>]*?)(\/?)>/g;
  let m;
  while ((m = re.exec(src))) {
    const raw = m[0];
    const tag = m[1];
    const selfClose = m[3] === '/';
    if (raw[1] === '/') {
      const top = stack.pop();
      if (top !== tag) errors.push(`${path.relative(ROOT, file)}: 闭合标签 <${tag}> 与 <${top || '空'}> 不匹配`);
    } else if (!selfClose) {
      stack.push(tag);
    }
  }
  if (stack.length) {
    errors.push(`${path.relative(ROOT, file)}: 未闭合标签 ${stack.join(', ')}`);
  }
}

function existsRef(base, ref) {
  if (ref.startsWith('/')) {
    const p = path.join(MP, ref.slice(1));
    return fs.existsSync(p + '.js') || fs.existsSync(p + '.wxml') || fs.existsSync(p + '.json');
  }
  const p = path.resolve(base, ref);
  return fs.existsSync(p + '.js') || fs.existsSync(p + '.wxml') || fs.existsSync(p + '.json');
}

function checkAppConfig() {
  const appJsonPath = path.join(MP, 'app.json');
  if (!fs.existsSync(appJsonPath)) {
    errors.push('缺少 miniprogram/app.json');
    return;
  }
  const app = JSON.parse(fs.readFileSync(appJsonPath, 'utf8'));
  for (const page of app.pages || []) {
    for (const ext of ['js', 'wxml', 'wxss', 'json']) {
      const file = path.join(MP, `${page}.${ext}`);
      if (!fs.existsSync(file)) errors.push(`app.json 页面缺失文件: ${page}.${ext}`);
    }
  }
}

function checkUsingComponents(file) {
  let cfg;
  try {
    cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    return;
  }
  const base = path.dirname(file);
  for (const [name, ref] of Object.entries(cfg.usingComponents || {})) {
    if (!existsRef(base, ref)) errors.push(`${path.relative(ROOT, file)}: usingComponents.${name} 路径不存在 (${ref})`);
  }
}

walk(ROOT, (file) => {
  if (file.endsWith('.js')) checkJs(file);
  else if (file.endsWith('.json')) checkJson(file);
  else if (file.endsWith('.wxml')) checkWxml(file);
  else if (file.endsWith('.wxss')) checkWxss(file);
});
checkAppConfig();
walk(MP, (file) => {
  if (file.endsWith('.json')) checkUsingComponents(file);
});

if (errors.length) {
  console.error(`[check:syntax] ${errors.length} 处错误`);
  for (const e of errors) console.error(' -', e);
  process.exit(1);
}
console.log(`[check:syntax] 通过：${jsCount} 个 JS、${jsonCount} 个 JSON、${wxmlCount} 个 WXML、${wxssCount} 个 WXSS`);
