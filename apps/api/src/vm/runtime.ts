/**
 * 生成的脚本里的虚拟机（解释器）。
 *
 * 这里的所有代码都是**字符串模板** —— 它不会在服务端执行，只会被拼进下发脚本。
 * 因此：
 *   · 变量名压成单字母
 *   · 关键成员名（charCodeAt / toUpperCase / toString / atob …）走字符串表，
 *     运行时才解出来，静态看是一堆加密片段
 *   · 指令流与常量池整体 XOR 后 base64，只有运行时才成型
 */
export const VM_RUNTIME = String.raw`
var P = __PERM__;
var B = "__CODE__";
var KY = __KEY__;
var T = __STRTAB__;

function _x(s, k) {
  var r = atob(s), o = [], i;
  for (i = 0; i < r.length; i++) o.push(String["fromCharCode"](r.charCodeAt(i) ^ k[i % k.length]));
  return o.join("");
}
function _s(i) {
  return _x(T[i], [17, 43, 89]);
}

/* 字符串表：成员名与内建名 */
var SA = _s(0), SB = _s(1), SC = _s(2), SD = _s(3), SE = _s(4), SF = _s(5);

/* 反置换表：存储的操作码 → ISA 编号 */
var R = [];
(function () {
  for (var i = 0; i < P.length; i++) R[P[i]] = i;
})();

var M = JSON.parse(_x(B, KY));
var C = M.c, K = M.k, F = M.f;

/* 原生操作表：索引与编译期 NATIVES 一致 */
var N = [
  function (s, i) { return s[SA](i); },
  function (a, v) { a[SB](v); return v; },
  function (s) { return s[SC](); },
  function (v) { return String(v); },
  function (v) { return (v & 255)[SD](16); },
  function (a, b) { return a[SE](b); }
];

function _run(fi, args) {
  var f = F[fi];
  var L = new Array(f.s);
  var i;
  for (i = 0; i < args.length; i++) L[i] = args[i];
  var st = [];
  var pc = f.e;
  var op, a, b, x, y, z;

  for (;;) {
    op = R[C[pc]];
    a = C[pc + 1];
    b = C[pc + 2];
    pc += 3;

    if (op === 0) return st.pop();
    if (op === 1) { st.push(K[a]); continue; }
    if (op === 2) { st.push(L[a]); continue; }
    if (op === 3) { L[a] = st.pop(); continue; }
    if (op === 4) { st.pop(); continue; }
    if (op === 5) { st.push(st[st.length - 1]); continue; }
    if (op === 6) { x = st.pop(); y = st.pop(); st.push(x, y); continue; }

    if (op === 10) { y = st.pop(); x = st.pop(); st.push(x + y); continue; }
    if (op === 11) { y = st.pop(); x = st.pop(); st.push(x - y); continue; }
    if (op === 12) { y = st.pop(); x = st.pop(); st.push(x * y); continue; }
    if (op === 13) { y = st.pop(); x = st.pop(); st.push(x / y); continue; }
    if (op === 14) { y = st.pop(); x = st.pop(); st.push(x % y); continue; }
    if (op === 15) { y = st.pop(); x = st.pop(); st.push(x & y); continue; }
    if (op === 16) { y = st.pop(); x = st.pop(); st.push(x | y); continue; }
    if (op === 17) { y = st.pop(); x = st.pop(); st.push(x ^ y); continue; }
    if (op === 18) { y = st.pop(); x = st.pop(); st.push(x << y); continue; }
    if (op === 19) { y = st.pop(); x = st.pop(); st.push(x >> y); continue; }
    if (op === 20) { y = st.pop(); x = st.pop(); st.push(x >>> y); continue; }
    if (op === 21) { st.push(~st.pop()); continue; }
    if (op === 22) { st.push(-st.pop()); continue; }
    if (op === 23) { st.push(!st.pop()); continue; }

    if (op === 30) { y = st.pop(); x = st.pop(); st.push(x === y); continue; }
    if (op === 31) { y = st.pop(); x = st.pop(); st.push(x !== y); continue; }
    if (op === 32) { y = st.pop(); x = st.pop(); st.push(x < y); continue; }
    if (op === 33) { y = st.pop(); x = st.pop(); st.push(x <= y); continue; }
    if (op === 34) { y = st.pop(); x = st.pop(); st.push(x > y); continue; }
    if (op === 35) { y = st.pop(); x = st.pop(); st.push(x >= y); continue; }

    if (op === 40) { pc = a; continue; }
    if (op === 41) { if (!st.pop()) pc = a; continue; }
    if (op === 42) { if (st.pop()) pc = a; continue; }

    if (op === 50) {
      y = new Array(b);
      for (i = b - 1; i >= 0; i--) y[i] = st.pop();
      st.push(N[a].apply(null, y));
      continue;
    }
    if (op === 51) {
      y = new Array(b);
      for (i = b - 1; i >= 0; i--) y[i] = st.pop();
      st.push(_run(a, y));
      continue;
    }
    if (op === 52) return st.pop();

    if (op === 60) { st.push(new Array(a)); continue; }
    if (op === 61) { z = st.pop(); y = st.pop(); st.push(y[z]); continue; }
    if (op === 62) { z = st.pop(); b = st.pop(); y = st.pop(); y[b] = z; continue; }
    if (op === 63) { st.push(st.pop().length); continue; }
    if (op === 64) { z = st.pop(); y = st.pop(); y[SB](z); continue; }

    throw new Error(SF);
  }
}

window.__cgSign = function (ticket, method, path, ts, nonce, body) {
  var r = _run(__ENTRY__, [ticket, method, path, ts, nonce, body]);
  return { sign: r[0], payload: r[1] };
};
`;
