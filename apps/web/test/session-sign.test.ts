#!/usr/bin/env node
/**
 * /session 请求的签名回归测试。
 *
 * 1.27.0 起 GET /session（探活）与 DELETE /session（登出）不再免鉴权，也就和别的
 * 控制台接口一样要带 X-Sign / X-Timestamp / X-Nonce。曾经整段 /session 都跳过签名：
 * access 过期 → 探活 401 UNAUTHORIZED → refresh 成功 → 再探活时没带签名
 * → 401 BAD_SIGNATURE「缺 X-Sign / X-Timestamp / X-Nonce」。
 *
 * 这里在 Node 里起一个记录请求头的假服务端，直接打 client.ts 的 axios 实例，
 * 逐条断言哪些 /session 请求要签名、哪些登录入口免签名。
 *
 * 运行：node --experimental-strip-types apps/web/test/session-sign.test.ts
 */
import http from "node:http";

let pass = 0;
let fail = 0;
function ok(name: string, cond: boolean, extra = ""): void {
  if (cond) {
    pass++;
    console.log("  PASS  " + name);
  } else {
    fail++;
    console.log("  FAIL  " + name + (extra ? " :: " + extra : ""));
  }
}
function eq(name: string, actual: unknown, expected: unknown): void {
  ok(name, actual === expected, "expected=" + JSON.stringify(expected) + " actual=" + JSON.stringify(actual));
}

const { http: api, setTicket, setSignProvider } = await import("../src/api/client.ts");

const seen: Array<{ method: string; url: string; headers: Record<string, string | string[] | undefined> }> = [];
const server = http.createServer((req, res) => {
  seen.push({ method: req.method ?? "", url: req.url ?? "", headers: req.headers });
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ code: "OK", data: {}, msg: "ok", time: Date.now(), rid: "t" }));
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const port = (server.address() as { port: number }).port;

/* 用相对 url 打（和浏览器里一样，cfg.url 是 /session、/overview） */
api.defaults.baseURL = "http://127.0.0.1:" + port;

const signedCalls: string[] = [];
setSignProvider(async (ticket: string, method: string, url: string) => {
  signedCalls.push(method + " " + url);
  return { "X-Sign": "sig-" + ticket, "X-Timestamp": "1700000000", "X-Nonce": "n-" + signedCalls.length };
});
setTicket("t1");

async function call(method: "get" | "post" | "delete", url: string): Promise<void> {
  await api.request({ method, url, data: method === "post" ? {} : undefined });
}
function last(): Record<string, string | string[] | undefined> {
  return seen[seen.length - 1]!.headers;
}

console.log("=== A. 要签名的 /session 请求（1.27.0 起不再免鉴权） ===");
await call("get", "/session");
ok("GET /session 带 X-Sign", !!last()["x-sign"], JSON.stringify(last()));
ok("GET /session 带 X-Timestamp", !!last()["x-timestamp"]);
ok("GET /session 带 X-Nonce", !!last()["x-nonce"]);
ok("GET /session 带 Authorization", String(last()["authorization"] ?? "").startsWith("Bearer t1"));
eq("GET /session 走的是签名提供者", signedCalls[signedCalls.length - 1], "get http://127.0.0.1:" + port + "/session");

await call("delete", "/session");
ok("DELETE /session 带 X-Sign", !!last()["x-sign"], JSON.stringify(last()));
ok("DELETE /session 带 X-Nonce", !!last()["x-nonce"]);

console.log("=== B. 三个登录入口免签名（与后端 preValidation 豁免表一致） ===");
await call("post", "/session");
ok("POST /session（登录）不带 X-Sign", !last()["x-sign"], JSON.stringify(last()));

await call("get", "/session/challenge");
ok("GET /session/challenge 不带 X-Sign", !last()["x-sign"], JSON.stringify(last()));

await call("post", "/session/refresh");
ok("POST /session/refresh 不带 X-Sign", !last()["x-sign"], JSON.stringify(last()));

console.log("=== C. 其它接口照旧签名 ===");
await call("get", "/overview");
ok("GET /overview 带 X-Sign", !!last()["x-sign"], JSON.stringify(last()));

console.log("");
console.log("PASS " + pass + "   FAIL " + fail);
server.close();
process.exit(fail ? 1 : 0);
