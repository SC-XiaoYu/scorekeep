/* 统一云函数调用：requestId 幂等、弱网重试、serverTime 校准（开发文档 4.1） */
'use strict';

const { uuid } = require('../utils/uuid');

const FN_NAME = 'app-api';
const RETRY_DELAY = 400;

function setClockOffset(serverTime) {
  if (!serverTime) return;
  try {
    const app = getApp();
    if (app && app.globalData) app.globalData.clockOffset = serverTime - Date.now();
  } catch (e) {
    // ignore
  }
}

function clockOffset() {
  try {
    return getApp().globalData.clockOffset || 0;
  } catch (e) {
    return 0;
  }
}

function rawCall(action, payload, requestId) {
  return wx.cloud
    .callFunction({
      name: FN_NAME,
      data: { action, requestId, payload: payload || {} }
    })
    .then((res) => {
      const result = res && res.result;
      if (!result) {
        const e = new Error('服务开小差了，请重试');
        e.code = 'ERR_INTERNAL';
        throw e;
      }
      setClockOffset(result.serverTime);
      if (!result.ok) {
        const e = new Error(result.msg || '操作失败，请重试');
        e.code = result.code || 'ERR_INTERNAL';
        e.detail = result.detail || null;
        throw e;
      }
      if (result.permissions) {
        try {
          const app = getApp();
          if (app && app.globalData) app.globalData.lastPermissions = result.permissions;
        } catch (e) {
          // ignore
        }
      }
      return result.data;
    });
}

/**
 * @param {string} action
 * @param {object} [payload]
 * @param {object} [opts] {retry:boolean, requestId:string}
 */
function call(action, payload, opts) {
  const o = opts || {};
  const requestId = o.requestId || uuid();
  const retry = o.retry !== false;
  const attempt = (left) =>
    rawCall(action, payload, requestId).catch((e) => {
      const msg = String((e && (e.errMsg || e.message)) || '');
      const network = !e || !e.code || /fail|timeout|network|ERR_INTERNAL/i.test(msg);
      // 只对「没有明确业务错误码」的网络失败重试一次，复用同一 requestId
      if (retry && left > 0 && network && (!e || !/^ERR_/.test(e.code || ''))) {
        return new Promise((resolve) => {
          setTimeout(() => resolve(attempt(left - 1)), RETRY_DELAY);
        });
      }
      throw e;
    });
  return attempt(retry ? 1 : 0);
}

module.exports = { call, clockOffset, setClockOffset };
