#!/usr/bin/env node
/* CI 校验：双端 core/lib 必须与 packages 源一致（开发文档 2.2） */
'use strict';

const fs = require('fs');
const path = require('path');
const { CORE_SRC, LIB_SRC, CORE_TARGETS, LIB_TARGETS } = require('./sync-core');

const BANNER = '/* AUTO-GENERATED from ';

function expected(source, origin, rewrite) {
  let s = source;
  if (rewrite) s = s.replace(/require\('\.\.\/core\/src\//g, "require('../core/");
  return `${BANNER}${origin} — DO NOT EDIT */\n${s}`;
}

function compareDir(srcDir, targets, originPrefix, rewrite) {
  const errors = [];
  const files = fs.readdirSync(srcDir).filter((f) => f.endsWith('.js'));
  for (const target of targets) {
    for (const f of files) {
      const file = path.join(target, f);
      if (!fs.existsSync(file)) {
        errors.push(`缺失 ${path.relative(process.cwd(), file)}`);
        continue;
      }
      const actual = fs.readFileSync(file, 'utf8');
      const want = expected(fs.readFileSync(path.join(srcDir, f), 'utf8'), `${originPrefix}/${f}`, rewrite);
      if (actual !== want) errors.push(`内容不一致 ${path.relative(process.cwd(), file)}（先跑 npm run sync:core）`);
    }
  }
  // 目标目录里已删除/改名的旧副本也要发现（审查报告 P2）
  for (const target of targets) {
    if (!fs.existsSync(target)) continue;
    for (const f of fs.readdirSync(target).filter((x) => x.endsWith('.js'))) {
      if (files.indexOf(f) >= 0) continue;
      const content = fs.readFileSync(path.join(target, f), 'utf8');
      if (content.indexOf(BANNER + originPrefix + '/') === 0) {
        errors.push(`多余副本 ${path.relative(process.cwd(), path.join(target, f))}`);
      }
    }
  }
  return errors;
}

function main() {
  const errors = []
    .concat(compareDir(CORE_SRC, CORE_TARGETS, 'packages/core/src', false))
    .concat(compareDir(LIB_SRC, LIB_TARGETS, 'packages/cloud-lib', true));
  if (errors.length) {
    console.error('[check:core] 失败：');
    for (const e of errors) console.error(' -', e);
    process.exit(1);
  }
  console.log('[check:core] 通过：core/lib 双端一致');
}

if (require.main === module) main();
module.exports = { main };
