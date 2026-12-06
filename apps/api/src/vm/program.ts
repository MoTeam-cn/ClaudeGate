/**
 * 被编译成字节码的签名程序（受限 JS 子集）。
 *
 * 这段源码**不会下发** —— 它是编译器的输入。用户看到的是编译出的数字流。
 * 用受限子集是有意的：语法面越小，编译器越可信，出错面越小。
 */
export const SIGN_PROGRAM = `
function ror(x, n) {
  return (x >>> n) | (x << (32 - n));
}

function hex(bytes) {
  var o = "";
  var i = 0;
  var h = 0;
  for (i = 0; i < bytes.length; i = i + 1) {
    h = hex2(bytes[i] & 255);
    while (h.length < 2) {
      h = "0" + h;
    }
    o = o + h;
  }
  return o;
}

function utf8(s) {
  var out = [];
  var i = 0;
  var c = 0;
  var cp = 0;
  for (i = 0; i < s.length; i = i + 1) {
    c = charCodeAt(s, i);
    if (c < 128) {
      push(out, c);
    } else if (c < 2048) {
      push(out, 192 | (c >> 6));
      push(out, 128 | (c & 63));
    } else if (c < 55296 || c >= 57344) {
      push(out, 224 | (c >> 12));
      push(out, 128 | ((c >> 6) & 63));
      push(out, 128 | (c & 63));
    } else {
      i = i + 1;
      cp = 65536 + (((c & 1023) << 10) | (charCodeAt(s, i) & 1023));
      push(out, 240 | (cp >> 18));
      push(out, 128 | ((cp >> 12) & 63));
      push(out, 128 | ((cp >> 6) & 63));
      push(out, 128 | (cp & 63));
    }
  }
  return out;
}

function sha256(bytes) {
  var K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ];
  var h0 = 0x6a09e667;
  var h1 = 0xbb67ae85;
  var h2 = 0x3c6ef372;
  var h3 = 0xa54ff53a;
  var h4 = 0x510e527f;
  var h5 = 0x9b05688c;
  var h6 = 0x1f83d9ab;
  var h7 = 0x5be0cd19;
  var w = [];
  var msg = [];
  var i = 0;
  var j = 0;
  var len = bytes.length;
  var bits = 0;
  var hi = 0;
  var lo = 0;
  for (i = 0; i < len; i = i + 1) {
    msg[i] = bytes[i];
  }
  bits = len * 8;
  push(msg, 128);
  while (msg.length % 64 !== 56) {
    push(msg, 0);
  }
  hi = (bits - (bits % 4294967296)) / 4294967296;
  lo = bits % 4294967296;
  push(msg, (hi >>> 24) & 255);
  push(msg, (hi >>> 16) & 255);
  push(msg, (hi >>> 8) & 255);
  push(msg, hi & 255);
  push(msg, (lo >>> 24) & 255);
  push(msg, (lo >>> 16) & 255);
  push(msg, (lo >>> 8) & 255);
  push(msg, lo & 255);
  var a = 0;
  var b = 0;
  var c = 0;
  var d = 0;
  var e = 0;
  var f = 0;
  var g = 0;
  var k = 0;
  var s0 = 0;
  var s1 = 0;
  var ch = 0;
  var mj = 0;
  var t1 = 0;
  var t2 = 0;
  for (i = 0; i < msg.length; i = i + 64) {
    for (j = 0; j < 16; j = j + 1) {
      w[j] = (msg[i + j * 4] << 24) | (msg[i + j * 4 + 1] << 16) | (msg[i + j * 4 + 2] << 8) | msg[i + j * 4 + 3];
    }
    for (j = 16; j < 64; j = j + 1) {
      s0 = ror(w[j - 15], 7) ^ ror(w[j - 15], 18) ^ (w[j - 15] >>> 3);
      s1 = ror(w[j - 2], 17) ^ ror(w[j - 2], 19) ^ (w[j - 2] >>> 10);
      w[j] = (w[j - 16] + s0 + w[j - 7] + s1) | 0;
    }
    a = h0;
    b = h1;
    c = h2;
    d = h3;
    e = h4;
    f = h5;
    g = h6;
    k = h7;
    for (j = 0; j < 64; j = j + 1) {
      s1 = ror(e, 6) ^ ror(e, 11) ^ ror(e, 25);
      ch = (e & f) ^ (~e & g);
      t1 = (k + s1 + ch + K[j] + w[j]) | 0;
      s0 = ror(a, 2) ^ ror(a, 13) ^ ror(a, 22);
      mj = (a & b) ^ (a & c) ^ (b & c);
      t2 = (s0 + mj) | 0;
      k = g;
      g = f;
      f = e;
      e = (d + t1) | 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) | 0;
    }
    h0 = (h0 + a) | 0;
    h1 = (h1 + b) | 0;
    h2 = (h2 + c) | 0;
    h3 = (h3 + d) | 0;
    h4 = (h4 + e) | 0;
    h5 = (h5 + f) | 0;
    h6 = (h6 + g) | 0;
    h7 = (h7 + k) | 0;
  }
  var out = [];
  push(out, (h0 >>> 24) & 255);
  push(out, (h0 >>> 16) & 255);
  push(out, (h0 >>> 8) & 255);
  push(out, h0 & 255);
  push(out, (h1 >>> 24) & 255);
  push(out, (h1 >>> 16) & 255);
  push(out, (h1 >>> 8) & 255);
  push(out, h1 & 255);
  push(out, (h2 >>> 24) & 255);
  push(out, (h2 >>> 16) & 255);
  push(out, (h2 >>> 8) & 255);
  push(out, h2 & 255);
  push(out, (h3 >>> 24) & 255);
  push(out, (h3 >>> 16) & 255);
  push(out, (h3 >>> 8) & 255);
  push(out, h3 & 255);
  push(out, (h4 >>> 24) & 255);
  push(out, (h4 >>> 16) & 255);
  push(out, (h4 >>> 8) & 255);
  push(out, h4 & 255);
  push(out, (h5 >>> 24) & 255);
  push(out, (h5 >>> 16) & 255);
  push(out, (h5 >>> 8) & 255);
  push(out, h5 & 255);
  push(out, (h6 >>> 24) & 255);
  push(out, (h6 >>> 16) & 255);
  push(out, (h6 >>> 8) & 255);
  push(out, h6 & 255);
  push(out, (h7 >>> 24) & 255);
  push(out, (h7 >>> 16) & 255);
  push(out, (h7 >>> 8) & 255);
  push(out, h7 & 255);
  return out;
}

function hmac(key, msg) {
  var kb = utf8(key);
  var mb = utf8(msg);
  var i = 0;
  var ip = [];
  var op = [];
  if (kb.length > 64) {
    kb = sha256(kb);
  }
  while (kb.length < 64) {
    push(kb, 0);
  }
  for (i = 0; i < 64; i = i + 1) {
    push(ip, kb[i] ^ 54);
    push(op, kb[i] ^ 92);
  }
  return sha256(concat(op, sha256(concat(ip, mb))));
}

function sign(ticket, method, path, ts, nonce, body) {
  var bh = hex(sha256(utf8(body)));
  var payload = toUpper(method) + "\n" + path + "\n" + strOf(ts) + "\n" + nonce + "\n" + bh;
  var out = [];
  push(out, hex(hmac(ticket, payload)));
  push(out, payload);
  return out;
}
`;
