#!/usr/bin/env node
/* 同步共享代码：
 *   packages/core/src/*.js  → miniprogram/core/、cloudfunctions/app-api/core/、cloudfunctions/job-timer/core/
 *   packages/cloud-lib/*.js → cloudfunctions/app-api/lib/、cloudfunctions/job-timer/lib/
 * 云函数侧的 lib 会把 `../core/src/` 改写为 `../core/`（目录结构不同）。
 * 生成文件带 AUTO-GENERATED 头，禁止手改（开发文档 2.2）。
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const BANNER = '/* AUTO-GENERATED from ';

const CORE_SRC = path.join(ROOT, 'packages/core/src');
const LIB_SRC = path.join(ROOT, 'packages/cloud-lib');

const CORE_TARGETS = [
  path.join(ROOT, 'miniprogram/core'),
  path.join(ROOT, 'cloudfunctions/app-api/core'),
  path.join(ROOT, 'cloudfunctions/job-timer/core')
];
const LIB_TARGETS = [path.join(ROOT, 'cloudfunctions/app-api/lib'), path.join(ROOT, 'cloudfunctions/job-timer/lib')];

function jsFiles(dir) {
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.js'))
    .sort();
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function writeWithBanner(file, source, origin) {
  const banner = `${BANNER}${origin} — DO NOT EDIT */\n`;
  fs.writeFileSync(file, banner + source, 'utf8');
}

function cleanupStale(target, sourceFiles, originPrefix) {
  if (!fs.existsSync(target)) return;
  for (const f of jsFiles(target)) {
    if (sourceFiles.indexOf(f) >= 0) continue;
    const full = path.join(target, f);
    let head = '';
    try {
      head = fs.readFileSync(full, 'utf8').slice(0, 80);
    } catch (e) {
      continue;
    }
    if (head.indexOf('/* AUTO-GENERATED from ' + originPrefix + '/') === 0) {
      fs.unlinkSync(full);
    }
  }
}

function main() {
  ensureDir(ROOT);
  let count = 0;

  // core
  const coreFiles = jsFiles(CORE_SRC);
  for (const target of CORE_TARGETS) {
    ensureDir(target);
    cleanupStale(target, coreFiles, 'packages/core/src');
    for (const f of coreFiles) {
      const src = fs.readFileSync(path.join(CORE_SRC, f), 'utf8');
      writeWithBanner(path.join(target, f), src, `packages/core/src/${f}`);
      count += 1;
    }
  }

  // cloud-lib
  const libFiles = jsFiles(LIB_SRC);
  for (const target of LIB_TARGETS) {
    ensureDir(target);
    cleanupStale(target, libFiles, 'packages/cloud-lib');
    for (const f of libFiles) {
      let src = fs.readFileSync(path.join(LIB_SRC, f), 'utf8');
      src = src.replace(/require\('\.\.\/core\/src\//g, "require('../core/");
      writeWithBanner(path.join(target, f), src, `packages/cloud-lib/${f}`);
      count += 1;
    }
  }

  console.log(`[sync:core] 已同步 ${count} 个文件`);
}

if (require.main === module) main();
module.exports = { CORE_SRC, LIB_SRC, CORE_TARGETS, LIB_TARGETS, main };
