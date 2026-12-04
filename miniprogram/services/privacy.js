'use strict';

let ready = false;

function supported() {
  return typeof wx.requirePrivacyAuthorize === 'function';
}

/** 在调用 chooseAvatar / saveImageToPhotosAlbum 等隐私接口前确保已同意 */
function ensure() {
  if (!supported()) return Promise.resolve(true);
  if (ready) return Promise.resolve(true);
  return new Promise((resolve) => {
    wx.requirePrivacyAuthorize({
      success: () => {
        ready = true;
        resolve(true);
      },
      fail: () => resolve(false)
    });
  });
}

function openContract() {
  if (wx.openPrivacyContract) {
    wx.openPrivacyContract({
      fail: () => {
        wx.showToast({ title: '请在小程序设置中查看隐私指引', icon: 'none' });
      }
    });
  } else {
    wx.showToast({ title: '当前版本不支持查看隐私指引', icon: 'none' });
  }
}

function reset() {
  ready = false;
}

module.exports = { ensure, openContract, supported, reset };
