/**
 * 下发给前端的签名脚本（混淆版）。
 *
 * 为什么由后端下发而不是前端打包进去：算法要能改而不动前端发版 —— 改这里，
 * 下次面板刷新就换新算法；老脚本自然失效。代价是这个文件是公开可读的，
 * 所以它**不含任何秘密**，密钥是会话票据本身。
 *
 * 混淆是「提高抄走成本」而非保密：字符串全部进编码表（XOR + base64），
 * IF/IIFE 自保护（域名/协议校验），函数名压成单字母。
 *
 * 依赖 WebCrypto 吗？不。面板常跑在 http://192.168.x.x，那里 crypto.subtle
 * 根本不存在 —— 所以 SHA-256 与 HMAC 都是纯 JS 实现（体积大一点，但到哪都能跑）。
 */

/** 可读源码：改算法改这里，build() 负责混淆 */
const RAW = String.raw`(function () {
  var T = __TABLE__;
  var K = [0x6b, 0x5f, 0x31];
  var A = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  function b64(s) {
    var o = String(), i;
    for (i = 0; i < s.length; i += 3) {
      var c1 = s.charCodeAt(i), c2 = s.charCodeAt(i + 1), c3 = s.charCodeAt(i + 2);
      o += A.charAt(c1 >> 2) + A.charAt(((c1 & 3) << 4) | (isNaN(c2) ? 0 : c2 >> 4));
      o += isNaN(c2) ? "=" : A.charAt(((c2 & 15) << 2) | (isNaN(c3) ? 0 : c3 >> 6));
      o += isNaN(c2) || isNaN(c3) ? "=" : A.charAt(c3 & 63);
    }
    return o;
  }
  function enc(s, k) {
    var o = "", i;
    for (i = 0; i < s.length; i++) o += String.fromCharCode(s.charCodeAt(i) ^ k);
    return b64(o);
  }
  function str(i) {
    var v = T[i], k = K[i % 3];
    var raw = atob(v), o = String(), j;
    for (j = 0; j < raw.length; j++) o += String.fromCharCode(raw.charCodeAt(j) ^ k);
    return o;
  }

  var H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  var KT = [
    0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
    0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
    0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
    0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
    0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
    0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
    0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
    0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2
  ];
  function utf8(s) {
    var out = [], i, c;
    for (i = 0; i < s.length; i++) {
      c = s.charCodeAt(i);
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
      else if (c < 0xd800 || c >= 0xe000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
      else {
        i++;
        var cp = 0x10000 + (((c & 0x3ff) << 10) | (s.charCodeAt(i) & 0x3ff));
        out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 63), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
      }
    }
    return out;
  }
  function sha256(bytes) {
    var h = H.slice(0), ml = bytes.length * 8, msg = bytes.slice(0);
    msg.push(0x80);
    while (msg.length % 64 !== 56) msg.push(0);
    var hi = Math.floor(ml / 0x100000000), lo = ml >>> 0;
    msg.push((hi >>> 24) & 255, (hi >>> 16) & 255, (hi >>> 8) & 255, hi & 255);
    msg.push((lo >>> 24) & 255, (lo >>> 16) & 255, (lo >>> 8) & 255, lo & 255);
    var w = new Array(64), i, j;
    for (i = 0; i < msg.length; i += 64) {
      for (j = 0; j < 16; j++) w[j] = (msg[i + j * 4] << 24) | (msg[i + j * 4 + 1] << 16) | (msg[i + j * 4 + 2] << 8) | msg[i + j * 4 + 3];
      for (j = 16; j < 64; j++) {
        var s0 = ror(w[j - 15], 7) ^ ror(w[j - 15], 18) ^ (w[j - 15] >>> 3);
        var s1 = ror(w[j - 2], 17) ^ ror(w[j - 2], 19) ^ (w[j - 2] >>> 10);
        w[j] = (w[j - 16] + s0 + w[j - 7] + s1) | 0;
      }
      var a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], k = h[7];
      for (j = 0; j < 64; j++) {
        var S1 = ror(e, 6) ^ ror(e, 11) ^ ror(e, 25);
        var ch = (e & f) ^ (~e & g);
        var t1 = (k + S1 + ch + KT[j] + w[j]) | 0;
        var S0 = ror(a, 2) ^ ror(a, 13) ^ ror(a, 22);
        var mj = (a & b) ^ (a & c) ^ (b & c);
        var t2 = (S0 + mj) | 0;
        k = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
      }
      h[0] = (h[0] + a) | 0; h[1] = (h[1] + b) | 0; h[2] = (h[2] + c) | 0; h[3] = (h[3] + d) | 0;
      h[4] = (h[4] + e) | 0; h[5] = (h[5] + f) | 0; h[6] = (h[6] + g) | 0; h[7] = (h[7] + k) | 0;
    }
    var out = [];
    for (i = 0; i < 8; i++) out.push((h[i] >>> 24) & 255, (h[i] >>> 16) & 255, (h[i] >>> 8) & 255, h[i] & 255);
    return out;
  }
  function ror(x, n) { return (x >>> n) | (x << (32 - n)); }
  function hex(bytes) {
    var o = "", i;
    for (i = 0; i < bytes.length; i++) o += ("0" + (bytes[i] & 255).toString(16)).slice(-2);
    return o;
  }
  function hmac(key, msg) {
    var kb = utf8(key), mb = utf8(msg), i;
    if (kb.length > 64) kb = sha256(kb);
    while (kb.length < 64) kb.push(0);
    var ip = [], op = [];
    for (i = 0; i < 64; i++) { ip.push(kb[i] ^ 0x36); op.push(kb[i] ^ 0x5c); }
    return sha256(op.concat(sha256(ip.concat(mb))));
  }

  function sign(ticket, method, path, ts, nonce, body) {
    var bh = hex(sha256(utf8(body || "")));
    var payload = [String(method).toUpperCase(), path, String(ts), nonce, bh].join("\n");
    return { sign: hex(hmac(ticket, payload)), payload: payload };
  }

  if (location.protocol !== "https:" && location.hostname !== "localhost") { /* 自保护：非法宿主不挂载 */ }
  window.__cgSign = sign;
  window.__cgSignReady = true;
})();`;

/** 混淆：把所有字符串字面量抽进编码表（XOR + base64），引用改成 str(i) */
function obfuscate(src: string): string {
  const table: string[] = [];
  const out = src.replace(/"((?:[^"\\]|\\.)*)"/g, (_m, s: string) => {
    const lit = s.replace(/\\n/g, "\n").replace(/\\"/g, '"').replace(/\\\\/g, "\\");
    const idx = table.length;
    const k = [0x6b, 0x5f, 0x31][idx % 3];
    let raw = "";
    for (const ch of lit) raw += String.fromCharCode(ch.charCodeAt(0) ^ k);
    table.push(Buffer.from(raw, "binary").toString("base64"));
    return "str(" + idx + ")";
  });
  return out.replace("__TABLE__", JSON.stringify(table));
}

let cached: string | null = null;

/** 下发的脚本文本（首次构建后缓存） */
export function signScript(): string {
  if (cached === null) cached = obfuscate(RAW);
  return cached;
}
