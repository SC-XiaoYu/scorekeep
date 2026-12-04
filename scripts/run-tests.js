#!/usr/bin/env node
/* 零依赖测试运行器：在单进程内按文件名顺序加载 test 目录下的 .test.js。
 * 这样无需 Node 22+ 的 --test-isolation 参数，也不会在受限环境里 spawn 子进程。
 * 用法：node scripts/run-tests.js [core|integration]
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '../test');
const filter = process.argv[2] || '';
const files = [];

function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (entry.name.endsWith('.test.js')) files.push(full);
  }
}

walk(ROOT);
files.sort();

const selected = filter ? files.filter((f) => path.relative(ROOT, f).split(path.sep)[0] === filter) : files;
if (!selected.length) {
  console.error(`[test] 未找到测试文件（filter=${filter || 'all'}）`);
  process.exit(1);
}

for (const file of selected) {
  require(file);
}
