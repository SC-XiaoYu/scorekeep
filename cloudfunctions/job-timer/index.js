/* job-timer：每分钟执行 J-1~J-17（单文档认领去重，开发文档 5.6.2） */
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

exports.main = async () => {
  const ctx = { db, cloud, now };
  const results = {};
  for (const task of tasks) {
    const key = task.id;
    try {
      if (!(await claim(key))) {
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
  return { ok: true, at: now(), results };
};
