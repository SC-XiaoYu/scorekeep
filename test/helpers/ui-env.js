/* 小程序静态冒烟：在 Node 中加载页面/组件定义，校验事件处理函数存在（不渲染、不联网） */
'use strict';

const fs = require('fs');
const path = require('path');

const MP = path.resolve(__dirname, '../../miniprogram');
let captured = null;

function installEnv() {
  global.Page = (cfg) => {
    captured = cfg;
  };
  global.Component = (cfg) => {
    captured = cfg;
  };
  global.App = (cfg) => {
    captured = cfg;
  };
  global.getApp = () => ({ globalData: { theme: 'light', clockOffset: 0 } });
  global.wx = {
    getStorageSync: () => '',
    setStorageSync: () => {},
    removeStorageSync: () => {},
    getStorageInfoSync: () => ({ keys: [] }),
    getSystemInfoSync: () => ({ statusBarHeight: 20, theme: 'light', pixelRatio: 2 }),
    getWindowInfo: () => ({ pixelRatio: 2 }),
    onThemeChange: () => {},
    nextTick: (fn) => fn && fn(),
    showToast: () => {},
    navigateTo: (opts) => {
      global.__lastNavigate = opts && opts.url;
    },
    navigateBack: () => {},
    reLaunch: () => {},
    showModal: () => {},
    showLoading: () => {},
    hideLoading: () => {},
    setClipboardData: () => {},
    enableAlertBeforeUnload: () => {},
    disableAlertBeforeUnload: () => {},
    cloud: {
      init: () => {},
      database: () => ({ command: { gt: () => ({}), inc: () => ({}) } }),
      callFunction: () => Promise.resolve({ result: { ok: true, data: {} } }),
      uploadFile: () => Promise.resolve({ fileID: 'cloud://x' })
    }
  };
}

function load(file) {
  captured = null;
  const abs = path.join(MP, file);
  delete require.cache[require.resolve(abs)];
  require(abs);
  return captured;
}

function handlerNames(wxmlPath) {
  const tpl = fs.readFileSync(wxmlPath, 'utf8');
  const re = /\b(?:bind|catch|capture-bind|capture-catch)[:]?([a-zA-Z]+)\s*=\s*"([a-zA-Z0-9_]+)"/g;
  const names = new Map();
  let m;
  while ((m = re.exec(tpl))) names.set(m[2], m[1]);
  return names;
}

module.exports = { installEnv, load, handlerNames, MP };
