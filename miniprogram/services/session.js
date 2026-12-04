/* 登录态与用户资料（session.login 静默登录） */
'use strict';

const api = require('./api');
const storage = require('../utils/storage');

let loginPromise = null;

function app() {
  return getApp();
}

function user() {
  try {
    return app().globalData.user || storage.get('user', null);
  } catch (e) {
    return storage.get('user', null);
  }
}

function setUser(u) {
  try {
    app().globalData.user = u;
  } catch (e) {
    // ignore
  }
  storage.set('user', u);
}

function login(force) {
  if (loginPromise && !force) return loginPromise;
  loginPromise = api
    .call('session.login', {}, { retry: false })
    .then((data) => {
      setUser(data.user);
      try {
        app().globalData.noticeRequired = !!data.noticeRequired;
      } catch (e) {
        // ignore
      }
      storage.set('notice_required', !!data.noticeRequired);
      return data;
    })
    .catch((e) => {
      loginPromise = null;
      throw e;
    });
  return loginPromise;
}

function noticeRequired() {
  try {
    if (app().globalData.noticeRequired !== undefined) return !!app().globalData.noticeRequired;
  } catch (e) {
    // ignore
  }
  return storage.get('notice_required', true);
}

async function agreeNotice(version) {
  await api.call('notice.agree', { version }, { retry: false });
  try {
    app().globalData.noticeRequired = false;
  } catch (e) {
    // ignore
  }
  storage.set('notice_required', false);
}

async function updateProfile(patch) {
  const data = await api.call('user.updateProfile', patch);
  setUser(data.user);
  return data.user;
}

function reset() {
  loginPromise = null;
  setUser(null);
}

module.exports = { login, noticeRequired, agreeNotice, updateProfile, user, setUser, reset };
