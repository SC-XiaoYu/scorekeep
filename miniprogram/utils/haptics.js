/* 轻震动：待办模态「首次弹出」提醒（S5）。
 * 静默失败：不支持 / 用户关闭震动权限 / 非微信环境（无 wx）都不影响业务。
 */
'use strict';

function tap() {
  try {
    wx.vibrateShort({ type: 'light', fail: () => {} });
  } catch (e) {
    // 非微信环境或 API 不可用：静默忽略
  }
}

module.exports = { tap };
