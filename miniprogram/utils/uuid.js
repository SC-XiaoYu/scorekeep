/* requestId：客户端幂等键（8~64 字符，弱网重试复用同一个） */
'use strict';

function uuid() {
  const t = Date.now().toString(36);
  const r1 = Math.random().toString(36).slice(2, 10);
  const r2 = Math.random().toString(36).slice(2, 10);
  return `${t}-${r1}${r2}`;
}

module.exports = { uuid };
