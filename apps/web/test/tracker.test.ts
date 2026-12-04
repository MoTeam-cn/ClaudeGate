#!/usr/bin/env node
/**
 * 全局请求追踪的回归测试。
 *
 * 顶部进度条、右上角转圈图标、页面级进度条 —— 三个加载反馈全都读 requestState
 * 这一份状态。它要是数错了，UI 就是「永远在转」或者「永远不转」，而这在浏览器里
 * 很难看出一条是 bug 还是慢。
 *
 * 这里在 Node 里直接打 client.ts 的 axios 实例，验计数：
 *   - 在途数随请求进出正确增减（含并发）
 *   - 全部结束才把总数清零
 *   - 错误计数只增不清（顶层进度条靠它决定亮不亮红灯）
 *   - 401 会清掉本地令牌
 *
 * 运行：node --experimental-strip-types apps/web/test/tracker.test.ts
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const { http: api, requestState, setUnauthorizedHandler } = await import("../src/api/client.ts");

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

let pass = 0;
let fail = 0;
function ok(name: string, cond: boolean, detail = ""): void {
  if (cond) {
    pass++;
    console.log("  PASS  " + name);
  } else {
    fail++;
    console.log("  FAIL  " + name + (detail ? " :: " + detail : ""));
  }
}

const server = http.createServer((req, res) => {
  const delay = req.url === "/slow" ? 220 : 10;
  setTimeout(() => {
    res.writeHead(req.url === "/boom" ? 500 : 200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
  }, delay);
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const port = (server.address() as { port: number }).port;
const url = (p: string): string => "http://127.0.0.1:" + port + p;

/* axios 的请求拦截器在微任务里跑，所以发出去之后要让一拍再看计数 */
console.log("\n=== A. 空闲 ===");
ok("初始 pending=0", requestState.pending === 0);
ok("初始 total=0", requestState.total === 0);

console.log("\n=== B. 单个请求 ===");
const p1 = api.get(url("/slow"));
await sleep(0);
ok("发出后 pending=1", requestState.pending === 1, String(requestState.pending));
ok("total=1", requestState.total === 1, String(requestState.total));
ok("label 记了方法与路径", requestState.label.includes("/slow"), requestState.label);
await p1;
ok("结束后 pending=0", requestState.pending === 0, String(requestState.pending));
ok("total 归零", requestState.total === 0);
ok("记下了耗时", requestState.lastMs > 150, String(requestState.lastMs));
ok("成功的请求不加错误计数", requestState.errorSeq === 0, String(requestState.errorSeq));

console.log("\n=== C. 并发 ===");
const all = Promise.all([api.get(url("/slow")), api.get(url("/slow")), api.get(url("/slow"))]);
await sleep(0);
ok("并发时 pending=3", requestState.pending === 3, String(requestState.pending));
await all;
ok("全部结束 pending=0", requestState.pending === 0, String(requestState.pending));

console.log("\n=== D. 失败计数 ===");
const before = requestState.errorSeq;
await api.get(url("/boom")).catch(() => null);
ok("失败后 pending 归零", requestState.pending === 0, String(requestState.pending));
/* 关键：这个计数必须留着。早先版本在 pending 归零时把它复位，
   结果顶层进度条永远读不到「刚才失败了」，红灯从来没亮过 */
ok("失败计数 +1 且不被清掉", requestState.errorSeq === before + 1, before + " -> " + requestState.errorSeq);

console.log("\n=== E. 401 通知路由 ===");
/* 登录态现在在 HttpOnly Cookie 里，前端没有令牌可清 —— */
/* 401 时 client 只负责「通知」，跳转由 router 决定（避免 client 依赖路由） */
let notified = 0;
setUnauthorizedHandler(() => {
  notified += 1;
});

const s401 = http.createServer((_q, s) => {
  s.writeHead(401, { "content-type": "application/json" });
  s.end("{}");
});
await new Promise<void>((r) => s401.listen(0, "127.0.0.1", r));
const p401 = (s401.address() as { port: number }).port;
await api.get("http://127.0.0.1:" + p401 + "/x").catch(() => null);
await sleep(10);
ok("401 触发了未授权回调", notified === 1, "notified=" + notified);

/* /session 的 401 是「没登录」，不该再触发一次跳转 —— 否则登录页会自己把自己踢走 */
await api.get("http://127.0.0.1:" + p401 + "/session").catch(() => null);
await sleep(10);
ok("/session 的 401 不触发回调", notified === 1, "notified=" + notified);

server.close();
s401.close();

/* ================= F. 提示组件只能在 UiBridge 里调 =================
 *
 * naive-ui 的 useMessage / useDialog / useNotification 要求调用方**位于**对应
 * provider 内部。App.vue 自己就是 provider 的宿主，它的 setup 跑在 provider 外面，
 * 在那里调必然抛 "No outer <n-message-provider /> founded" —— 真实踩过一次。
 *
 * 现在这些 API 统一由 components/UiBridge.vue 在 provider 内提到模块级，
 * 别处一律用 ui.ts 的 toast / dialogBox。这条断言把这件事钉死。
 */
console.log("\n=== F. 提示组件调用点 ===");

const SRC = fileURLToPath(new URL("../src/", import.meta.url));
const COMPOSABLE_RE = /\b(useMessage|useDialog|useNotification)\s*\(\s*\)/;

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.(vue|ts)$/.test(entry.name)) out.push(full);
  }
  return out;
}

const offenders: string[] = [];
for (const file of walk(SRC)) {
  const rel = path.relative(SRC, file).replace(/\\/g, "/");
  /* UiBridge 就是那个「允许」的地方；ui.ts 只做类型导入，不调用 */
  if (rel === "components/UiBridge.vue" || rel === "ui.ts") continue;
  const text = fs.readFileSync(file, "utf8");
  /* 注释里提到名字不算 */
  const code = text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  if (COMPOSABLE_RE.test(code)) offenders.push(rel);
}
ok("没有别处直调 naive 的提示 composable", offenders.length === 0, offenders.join(", "));
ok("UiBridge 确实在 provider 内绑定",
  fs.readFileSync(path.join(SRC, "components/UiBridge.vue"), "utf8").includes("bindUi("));

console.log("");
console.log("PASS " + pass + "   FAIL " + fail);
process.exit(fail ? 1 : 0);
