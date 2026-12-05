/* 用户须知版本化（PRD「用户须知版本化」/ D-20）：NOTICE_VERSION 提升到 2 后
 * 1) 唯一源与三端生成件版本号一致；
 * 2) 老同意记录（noticeVersion=1）在 session.login 被判定为「需重新同意」，等于当前版本时不需要；
 * 3) notice.agree 只接受当前版本号，旧版本号被拒（防止「已同意旧版」被误记为新版）；
 * 4) 合规基线：三句声明原句逐字未变 + 章节数仍为 11 章。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { createHarness } = require('../helpers/harness');
const { MemDB } = require('../helpers/memdb');
const { installEnv, load } = require('../helpers/ui-env');

const MP = path.resolve(__dirname, '../../miniprogram');
const ROOT = path.resolve(__dirname, '../..');

const { NOTICE_VERSION } = require('../../packages/core/src/constants');
const { USER_NOTICE } = require('../../miniprogram/utils/notice');

test('NOTICE_VERSION = 2，且唯一源与 miniprogram / 两个云函数生成件完全一致', () => {
  assert.strictEqual(NOTICE_VERSION, 2, '须知正文已变更（24h + 到期后 1h 规则），版本号必须为 2');

  const copies = [
    'packages/core/src/constants.js',
    'miniprogram/core/constants.js',
    'cloudfunctions/app-api/core/constants.js',
    'cloudfunctions/job-timer/core/constants.js'
  ];
  for (const rel of copies) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const m = src.match(/const NOTICE_VERSION = (\d+);/);
    assert.ok(m, `${rel} 缺少 NOTICE_VERSION 定义`);
    assert.strictEqual(Number(m[1]), 2, `${rel} 的 NOTICE_VERSION 未同步为 2（生成件请跑 scripts/sync-core.js）`);
    assert.ok(/const NOTICE_VERSION = 2;\s*\/\/ D-20/.test(src), `${rel} 应保留 D-20 注释`);
  }
});

test('老同意记录 noticeVersion=1 触发重新同意；等于当前版本时不再要求', async () => {
  const h = createHarness();

  // 工装默认用户已同意「当前版本」→ 不要求重新同意
  const fresh = await h.act('A', 'session.login');
  assert.strictEqual(fresh.noticeVersion, NOTICE_VERSION);
  assert.strictEqual(fresh.currentNoticeVersion, 2);
  assert.strictEqual(fresh.noticeRequired, false, '已同意当前版本的记录不应要求重新同意');

  // 回放老记录：只同意过 V1（disclaimerAgreedAt 已有值，旧版用户真实形态）
  await h.db.collection('users').doc('A').update({ data: { noticeVersion: 1 } });
  const old = await h.act('A', 'session.login');
  assert.strictEqual(old.noticeVersion, 1);
  assert.strictEqual(old.currentNoticeVersion, 2);
  assert.strictEqual(old.noticeRequired, true, '同意过旧版（1 < 2）必须重新同意');

  // 同意当前版本后恢复「不需要」：证明 1 → 2 的迁移路径自洽
  assert.deepStrictEqual(await h.act('A', 'notice.agree', { version: NOTICE_VERSION }), { ok: true });
  const after = await h.act('A', 'session.login');
  assert.strictEqual(after.noticeVersion, 2);
  assert.strictEqual(after.noticeRequired, false, '同意 V2 后不应再要求重新同意');
});

test('notice.agree 只接受当前版本号：V1 与空版本号被拒，V2 通过', async () => {
  const h = createHarness();
  await h.act('A', 'session.login');

  for (const payload of [{ version: 1 }, {}]) {
    await assert.rejects(
      () => h.act('A', 'notice.agree', payload),
      (e) => e.code === 'ERR_INVALID_PARAM',
      `notice.agree(${JSON.stringify(payload)}) 应被拒绝，避免把「同意旧版」记成新版`
    );
  }
  assert.deepStrictEqual(await h.act('A', 'notice.agree', { version: 2 }), { ok: true });
});

test('合规基线：三句声明原句逐字未变，章节数仍为 11 章', () => {
  assert.deepStrictEqual(
    USER_NOTICE.statements.map((s) => s.text),
    ['本小程序永不提供任何支付功能', '仅作为记账工具使用', '与赌博无关'],
    '三句合规声明为原句，不得改写'
  );

  const titles = USER_NOTICE.chapters.map((c) => c.title);
  assert.deepStrictEqual(titles, [
    '一、产品定位',
    '二、关于「分」与金额',
    '三、请勿用于赌博',
    '四、数据留存与清空',
    '五、结算结果仅供参考',
    '六、网络与设备风险',
    '七、账号与隐私',
    '八、内容规范',
    '九、未成年人',
    '十、责任范围',
    '十一、须知更新'
  ]);
  assert.strictEqual(USER_NOTICE.chapters.length, 11, '章节数必须为 11 章');

  // V2 正文（Y2 结果）仍指向 24h + 到期后 1h 的到期规则
  const ch4 = USER_NOTICE.chapters[3].paragraphs.join('');
  assert.ok(/创建后 24 小时内有效/.test(ch4), '第四章缺失 24 小时有效期表述');
  assert.ok(/到期后 1 小时内无人续期或续期未通过的，由系统自动解散并清空实时数据/.test(ch4), '第四章到期规则表述被改动');
});

/* ── 端上版本号与唯一源一致性（P0 回归：端上写 1、后端收 2 → 所有老用户被锁死） */

test('USER_NOTICE.version 严格等于 NOTICE_VERSION（含类型），且端上不再硬编码数字', () => {
  // 类型必须同为 number：'2' === 2 为 false，字符串版本号会被后端 Number() 放过但会漂移
  assert.strictEqual(typeof USER_NOTICE.version, 'number', 'USER_NOTICE.version 必须是数字类型');
  assert.strictEqual(USER_NOTICE.version, NOTICE_VERSION, '端上须知版本号必须与 packages/core/src/constants.js 的 NOTICE_VERSION 严格相等');

  // 防回退：端上版本号必须引用共享常量，而不是再次写死数字
  const src = fs.readFileSync(path.join(MP, 'utils/notice.js'), 'utf8');
  assert.ok(
    /require\('\.\.\/core\/constants'\)/.test(src),
    'miniprogram/utils/notice.js 应 require ../core/constants（NOTICE_VERSION 单一来源）'
  );
  assert.ok(/version:\s*NOTICE_VERSION\b/.test(src), 'miniprogram/utils/notice.js 的 version 应引用 NOTICE_VERSION');
  assert.ok(!/version:\s*\d/.test(src), 'miniprogram/utils/notice.js 不得再硬编码数字版本号');

  // 调用点：须知页提交的必须是常量版本号，而不是字面量
  const disclaimer = fs.readFileSync(path.join(MP, 'pages/disclaimer/disclaimer.js'), 'utf8');
  assert.ok(
    /agreeNotice\(\s*USER_NOTICE\.version\s*\)/.test(disclaimer),
    'disclaimer.js 应以 USER_NOTICE.version 提交同意（不得写死版本号）'
  );
  // services/session.js 只透传版本号，不得有第二处写死
  const sessionSrc = fs.readFileSync(path.join(MP, 'services/session.js'), 'utf8');
  assert.ok(!/\bnoticeVersion\s*[:=]\s*\d/.test(sessionSrc), 'services/session.js 不得写死 noticeVersion');
});

test('关于页展示的须知版本号等于 NOTICE_VERSION', () => {
  installEnv();
  const about = load('pages/about/about.js');
  assert.ok(about, 'about 页未调用 Page()');
  assert.strictEqual(about.data.noticeVersion, NOTICE_VERSION, '关于页「须知 V{{noticeVersion}}」必须显示当前版本号');
  const wxml = fs.readFileSync(path.join(MP, 'pages/about/about.wxml'), 'utf8');
  assert.ok(/noticeVersion/.test(wxml), 'about.wxml 应展示 noticeVersion');
});

/* ── 网关层端到端：真实 index.js（租 wx-server-sdk 桩 + 内存 DB），验证写接口的须知门禁
 * 说明：harness 直接调 action，绕过 index.js 的 ERR_NOTICE_OUTDATED 门禁，
 *      所以必须单独在网关层跑一遍 login → agree → room.create 全链路。
 */
const gatewayState = { db: new MemDB({ strictSetId: true }), openid: 'A' };
let gateway = null;
let gatewaySeq = 0;

function loadGateway() {
  if (gateway) return gateway;
  // index.js 在模块加载时 cloud.database() 取到代理，测试间通过替换 gatewayState.db 复位
  const dbProxy = new Proxy(
    {},
    {
      get(_t, key) {
        const db = gatewayState.db;
        const v = db[key];
        return typeof v === 'function' ? v.bind(db) : v;
      },
      set(_t, key, v) {
        gatewayState.db[key] = v;
        return true;
      }
    }
  );
  const fakeCloud = {
    init() {},
    DYNAMIC_CURRENT_ENV: 'test-env',
    database: () => dbProxy,
    getWXContext: () => ({ OPENID: gatewayState.openid })
  };
  // 不新增依赖：仅在加载网关期间把 wx-server-sdk 解析到桩对象
  const Module = require('module');
  const origLoad = Module._load;
  Module._load = function (request) {
    if (request === 'wx-server-sdk') return fakeCloud;
    return origLoad.apply(this, arguments);
  };
  try {
    gateway = require('../../cloudfunctions/app-api/index');
  } finally {
    Module._load = origLoad;
  }
  return gateway;
}

async function gatewayCall(openid, action, payload) {
  const gw = loadGateway();
  gatewayState.openid = openid;
  gatewaySeq += 1;
  return gw.main({
    action,
    requestId: `req_${openid}_${gatewaySeq}_${String(Math.random()).slice(2, 8)}`,
    payload: payload || {}
  });
}

test('端到端（网关层）：新用户 login → agree(USER_NOTICE.version) → room.create 成功，不被 ERR_NOTICE_OUTDATED 拦住', async () => {
  gatewayState.db = new MemDB({ strictSetId: true });

  const login = await gatewayCall('NEW', 'session.login', {});
  assert.strictEqual(login.ok, true, `session.login 应成功，实际 ${login.code || '?'}`);
  assert.strictEqual(login.data.currentNoticeVersion, NOTICE_VERSION);
  assert.strictEqual(login.data.noticeRequired, true, '新用户（noticeVersion=0）必须先同意须知');

  // 关键回归：传的就是端上导出值；若它与 NOTICE_VERSION 漂移（历史 bug：端上 1、后端 2）此处必fail
  const agree = await gatewayCall('NEW', 'notice.agree', { version: USER_NOTICE.version });
  assert.strictEqual(agree.ok, true, `notice.agree(${USER_NOTICE.version}) 应成功；被拒说明端上版本号与 NOTICE_VERSION 漂移（${agree.code || '?'}）`);
  assert.strictEqual(agree.code, undefined);
  assert.deepStrictEqual(agree.data, { ok: true });

  const create = await gatewayCall('NEW', 'room.create', { settleMode: 'score' });
  assert.strictEqual(create.ok, true, `room.create 不应被 ERR_NOTICE_OUTDATED 拦住，实际 ${create.code || '?'}`);
  assert.ok(create.data && create.data.roomId, 'room.create 应返回 roomId');
  const room = (await gatewayState.db.collection('rooms').doc(create.data.roomId).get()).data;
  assert.strictEqual(room.ownerOpenid, 'NEW', '房间应真实落库并归房主所有');
});

test('端到端（网关层）：旧同意记录（noticeVersion = NOTICE_VERSION - 1）被要求重新同意，且旧版本号提交被拒', async () => {
  gatewayState.db = new MemDB({ strictSetId: true });
  const v = NOTICE_VERSION - 1;
  await gatewayState.db.collection('users').doc('OLD').set({
    data: {
      openid: 'OLD',
      nickName: '老用户',
      avatarFileID: null,
      noticeVersion: v,
      disclaimerAgreedAt: Date.parse('2026-12-04T12:00:00+08:00'),
      createdAt: Date.parse('2026-12-04T12:00:00+08:00'),
      updatedAt: Date.parse('2026-12-04T12:00:00+08:00'),
      lastLoginAt: Date.parse('2026-12-04T12:00:00+08:00')
    }
  });

  const login = await gatewayCall('OLD', 'session.login', {});
  assert.strictEqual(login.ok, true);
  assert.strictEqual(login.data.noticeVersion, v);
  assert.strictEqual(login.data.noticeRequired, true, '同意过旧版的用户必须重新同意');

  // 写接口被拦（这正是线上「老用户创建不了房间」的表现）
  const blocked = await gatewayCall('OLD', 'room.create', { settleMode: 'score' });
  assert.strictEqual(blocked.ok, false);
  assert.strictEqual(blocked.code, 'ERR_NOTICE_OUTDATED', '未同意当前版本时写接口必须被 ERR_NOTICE_OUTDATED 拦住');

  // 用旧版本号提交同意必须被拒（防止「同意旧版」被记成新版）
  const staleAgree = await gatewayCall('OLD', 'notice.agree', { version: v });
  assert.strictEqual(staleAgree.ok, false);
  assert.strictEqual(staleAgree.code, 'ERR_INVALID_PARAM', '用旧版本号提交 notice.agree 必须被拒');

  // 用端上导出的当前版本号重新同意后放行
  const reAgree = await gatewayCall('OLD', 'notice.agree', { version: USER_NOTICE.version });
  assert.strictEqual(reAgree.ok, true, `重新同意（${USER_NOTICE.version}）应成功`);
  const created = await gatewayCall('OLD', 'room.create', { settleMode: 'score' });
  assert.strictEqual(created.ok, true, '重新同意当前版本后 room.create 应放行');
  assert.ok(created.data && created.data.roomId);

  const user = (await gatewayState.db.collection('users').doc('OLD').get()).data;
  assert.strictEqual(user.noticeVersion, NOTICE_VERSION, '同意后用户记录应写为当前版本号');
});
