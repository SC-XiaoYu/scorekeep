/* job-timer：每分钟执行 J-1~J-19（单文档认领去重，开发文档 5.6.2） */
'use strict';

const cloud = require('wx-server-sdk');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

const db = cloud.database();
const { now } = require('./core/time');
const { isDuplicateKey } = require('./lib/db');

const tasks = [
  require('./tasks/batch'),
  require('./tasks/revoke'),
  require('./tasks/settle'),
  require('./tasks/lifecycle')
];

/** 单分钟认领锁：jobs._id 唯一性即分布式锁 */
async function claim(name) {
  const ts = now();
  const id = `job_${name}_${Math.floor(ts / 60000)}`;
  try {
    await db.collection('jobs').add({
      data: { _id: id, task: name, at: ts, expireAt: ts + 2 * 86400000 }
    });
    return true;
  } catch (e) {
    if (isDuplicateKey(e)) return false;
    throw e;
  }
}

exports.main = async (event) => {
  const ctx = { db, cloud, now };
  // 支持手动调用：{ task: 'all' } 或 { task: 'J-1' }（任务组）；手动调用跳过分钟锁
  const requested = event && event.task;
  const manual = !!requested;
  const list = !requested || requested === 'all' ? tasks : tasks.filter((t) => t.id === requested);
  const results = {};
  if (!list.length) {
    return { ok: false, code: 'ERR_UNKNOWN_TASK', task: requested, at: now() };
  }
  for (const task of list) {
    const key = task.id;
    try {
      if (!manual && !(await claim(key))) {
        results[key] = 'skipped';
        continue;
      }
      const out = await task.run(ctx);
      results[key] = out;
    } catch (e) {
      results[key] = 'error';
      console.error('[job-timer] task failed', key, e && e.stack ? e.stack : e);
    }
  }
  return { ok: true, at: now(), manual, results };
};
