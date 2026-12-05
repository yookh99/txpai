'use strict';
// node:crypto 중 시제품이 쓰는 부분만. 체험판은 브라우저 안에서만 돌므로 비밀번호 해시는 sha256으로 단순화.
const { sha256 } = require('js-sha256');
const { Buffer } = require('buffer');
const toBytes = (x) => (typeof x === 'string' ? new TextEncoder().encode(x) : x);
module.exports = {
  randomBytes: (n) => { const b = new Uint8Array(n); globalThis.crypto.getRandomValues(b); return Buffer.from(b); },
  createHash: () => { const h = sha256.create(); const o = { update: (x) => { h.update(toBytes(x)); return o; }, digest: (enc) => (enc === 'hex' ? h.hex() : Buffer.from(h.arrayBuffer())) }; return o; },
  scryptSync: (pw, salt, len) => Buffer.from(sha256.arrayBuffer(`${salt}:${pw}`)).subarray(0, len),
  timingSafeEqual: (a, b) => a.length === b.length && a.every((v, i) => v === b[i]),
};
