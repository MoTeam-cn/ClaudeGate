/**
 * /_web/pre.js —— 前端只认这一个固定地址。
 *
 * 它做的事：
 *   1. 拿会话票据
 *   2. 取 /api/preSign/manifest.json 得到当前签名脚本的真实地址
 *      （/api/preSign/<ts>/<hash>.js —— 换算法就换地址，旧地址 404）
 *   3. 带票据把脚本文本取回来并执行，挂到 window.__cgSign
 *
 * 为什么不用 <script src>：那样浏览器不会带 Authorization 头，
 * 而签名脚本是要鉴权的（不然谁都能拿一份去研究）。所以走 fetch + 执行。
 * 对外只暴露一个 Promise：window.__cgPreReady。
 */
export const PRE_JS = String.raw`(function () {
  "use strict";
  if (window.__cgPreReady) return;

  function ticket() {
    try { return localStorage.getItem("cg_ticket") || ""; } catch (e) { return ""; }
  }

  window.__cgPreReady = (async function () {
    var t = ticket();
    if (!t) throw new Error("pre: 没有会话票据");

    var r = await fetch(location.pathname + "api/preSign/manifest.json", {
      headers: { Authorization: "Bearer " + t },
      cache: "no-store"
    });
    if (!r.ok) throw new Error("pre: 清单 HTTP " + r.status);
    var m = await r.json();

    var s = await fetch(m.url, {
      headers: { Authorization: "Bearer " + t },
      cache: "no-store"
    });
    if (!s.ok) throw new Error("pre: 脚本 HTTP " + s.status);

    var code = await s.text();
    (new Function(code))();

    if (typeof window.__cgSign !== "function") throw new Error("pre: 脚本没有挂载 __cgSign");
    return true;
  })();
})();
`;
