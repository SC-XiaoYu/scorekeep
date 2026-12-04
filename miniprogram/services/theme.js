/* 主题：浅色 / 深色 / 跟随系统；持久化 + 系统变化监听（PRD 4.14.2） */
'use strict';

const storage = require('../utils/storage');

const KEY = 'theme_mode';
let mode = storage.get(KEY, 'system');
let listeners = [];

function systemTheme() {
  try {
    const info = wx.getSystemInfoSync();
    return info.theme === 'dark' ? 'dark' : 'light';
  } catch (e) {
    return 'light';
  }
}

function resolve() {
  return mode === 'system' ? systemTheme() : mode === 'dark' ? 'dark' : 'light';
}

function get() {
  return resolve();
}

function getMode() {
  return mode;
}

function notify() {
  const t = get();
  try {
    const app = getApp();
    if (app && app.globalData) app.globalData.theme = t;
  } catch (e) {
    // ignore
  }
  for (const fn of listeners) {
    try {
      fn(t);
    } catch (e) {
      // ignore
    }
  }
  return t;
}

function setMode(next) {
  mode = next === 'dark' || next === 'light' ? next : 'system';
  storage.set(KEY, mode);
  return notify();
}

function onChange(fn) {
  listeners.push(fn);
  return function off() {
    listeners = listeners.filter((x) => x !== fn);
  };
}

function init() {
  try {
    if (wx.onThemeChange) {
      wx.onThemeChange(() => {
        if (mode === 'system') notify();
      });
    }
  } catch (e) {
    // ignore
  }
}

module.exports = { KEY, init, get, getMode, setMode, onChange, resolve };
