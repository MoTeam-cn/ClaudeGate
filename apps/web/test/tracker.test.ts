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
import http from "node:http";

/* client.ts 只在函数体内碰 localStorage，给个假的就能在 Node 里跑 */
const store: Record<string, string> = {};
(globalThis as unknown as { localStorage: unknown }).localStorage = {
  getItem: (k: string) => store[k] ?? null,
  setItem: (k: string, v: string) => {
    store[k] = v;
  },
  removeItem: (k: string) => {
    delete store[k];
  }
};

const { http: api, requestState } = await import("../src/api/client.ts");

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

console.log("\n=== E. 401 清令牌 ===");
store["cg_admin"] = "old-token";
const s401 = http.createServer((_q, s) => {
  s.writeHead(401, { "content-type": "application/json" });
  s.end("{}");
});
await new Promise<void>((r) => s401.listen(0, "127.0.0.1", r));
const p401 = (s401.address() as { port: number }).port;
await api.get("http://127.0.0.1:" + p401 + "/x").catch(() => null);
await sleep(10);
ok("401 之后令牌被清掉", !store["cg_admin"], String(store["cg_admin"]));

server.close();
s401.close();

console.log("");
console.log("PASS " + pass + "   FAIL " + fail);
process.exit(fail ? 1 : 0);
