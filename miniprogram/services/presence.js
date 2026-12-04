/* 心跳与离开房间：收集期 25s / 平时 60s（D-04） */
'use strict';

const api = require('./api');

let timer = null;
let roomId = null;
let hidden = false;
let collecting = false;
let stopped = true;

function nextDelay() {
  return collecting ? 25000 : 60000;
}

function schedule() {
  if (timer) clearTimeout(timer);
  timer = setTimeout(tick, nextDelay());
}

async function tick() {
  if (stopped || !roomId) return;
  try {
    const data = await api.call(
      'room.heartbeat',
      { roomId, page: hidden ? 'other' : 'room' },
      { retry: false }
    );
    if (data && data.autoReconciled) {
      // 对账由 watch 推送刷新，这里无需处理
    }
  } catch (e) {
    // 心跳失败不打断页面，由 watch 的重连提示承担
  }
  schedule();
}

function start(id, isCollecting) {
  stop(false);
  roomId = id;
  stopped = false;
  hidden = false;
  collecting = !!isCollecting;
  tick();
}

function setCollecting(v) {
  collecting = !!v;
}

function pageHide() {
  hidden = true;
  if (roomId) api.call('room.leave', { roomId }, { retry: false }).catch(() => {});
}

function pageShow() {
  hidden = false;
  if (!stopped && roomId) tick();
}

function stop(leave) {
  stopped = true;
  if (timer) clearTimeout(timer);
  timer = null;
  if (leave && roomId) {
    api.call('room.leave', { roomId }, { retry: false }).catch(() => {});
  }
  roomId = null;
}

module.exports = { start, stop, pageHide, pageShow, setCollecting };
