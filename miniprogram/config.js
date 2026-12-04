/* 全局配置：云环境、同步模式、版本号 */
'use strict';

const APP_VERSION = '0.1.0';

// 部署时填入云开发环境 ID；留空则使用「当前环境」
const ENV_ID = '';
const ENV_MAP = {
  develop: '',
  trial: '',
  release: ''
};

function resolveEnv() {
  try {
    const info = wx.getAccountInfoSync();
    const version = info && info.miniProgram ? info.miniProgram.envVersion : 'develop';
    return ENV_MAP[version] || ENV_ID;
  } catch (e) {
    return ENV_ID;
  }
}

module.exports = {
  APP_VERSION,
  ENV_ID,
  resolveEnv,
  // watch：4 路实时监听；poll：5 秒轮询（安全规则不可用时降级，D-03）
  SYNC_MODE: 'watch',
  SYNC_POLL_MS: 5000
};
