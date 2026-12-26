/**
 * 请求签名用例。
 *
 * 单独起一个 SIGN_MODE=on 的实例 —— app.test.ts 那份关掉了签名（那边测的是
 * 路由与信封，逐条算 HMAC 只会让失败原因变模糊）。
 */
import { createHmac, createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";

import { createRuntime } from "@claudegate/core/src/server.ts";
import { createApp } from "../src/app.ts";

let pass = 0;
let fail = 0;
function ok(name: string, cond: boolean, extra = ""): void {
  if (cond) {
    pass++;
    console.log("  PASS " + name);
  } else {
    fail++;
    console.log("  FAIL " + name + (extra ? " :: " + extra : ""));
  }
}
function eq(name: string, actual: unknown, expected: unknown): void {
  ok(name, actual === expected, "expected=" + JSON.stringify(expected) + " actual=" + JSON.stringify(actual));
}

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "cg-sign-"));
const runtime = createRuntime({
  PORT: "0",
  HOST: "127.0.0.1",
  DATA_DIR: dataDir,
  SECRET: "sign-test-secret",
  ADMIN_TOKEN: "sign-test-admin",
  SIGN_MODE: "on",
  IP_CHECK: "off",
  TOKEN_AUTO_REFRESH: "off",
  LOG_LEVEL: "error",
  CG_ENV_FILE: ""
});
const app = createApp(runtime);
await app.listen({ port: 0, host: "127.0.0.1" });
const base = "http://127.0.0.1:" + (app.server.address() as AddressInfo).port;

/* 登录换票据（先走握手：GET challenge → 带 csrf 头 + Cookie 的 POST session） */
const chRes = await fetch(base + "/panel/api/session/challenge");
const ch = ((await chRes.json()) as { data: { csrf: string; challenge: string } }).data;
const loginCookie = (chRes.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
const login = await fetch(base + "/panel/api/session", {
  method: "POST",
  headers: { "content-type": "application/json", "x-csrf-token": ch.csrf, cookie: loginCookie },
  body: JSON.stringify({ key: "sign-test-admin", challenge: ch.challenge })
});
const ticket = ((await login.json()) as { data: { token: string } }).data.token;
ok("拿到票据", typeof ticket === "string" && ticket.length > 10);

function sign(method: string, path: string, ts: string, nonce: string, body = ""): string {
  const payload = [method, path, ts, nonce, createHash("sha256").update(body).digest("hex")].join("\n");
  return createHmac("sha256", ticket).update(payload).digest("hex");
}

async function call(headers: Record<string, string>, path = "/panel/api/overview"): Promise<Response> {
  return fetch(base + path, { headers: { authorization: "Bearer " + ticket, ...headers } });
}

console.log("=== 请求签名 ===");

const ts1 = String(Math.floor(Date.now() / 1000));
const nonce1 = "nonce-aaaa-1";
eq("签名正确 → 200", (await call({ "x-sign": sign("GET", "/panel/api/overview", ts1, nonce1), "x-timestamp": ts1, "x-nonce": nonce1 })).status, 200);

eq("缺签名头 → 401", (await call({})).status, 401);

const ts2 = String(Math.floor(Date.now() / 1000));
const nonce2 = "nonce-aaaa-2";
eq(
  "签名错 → 401",
  (await call({ "x-sign": "deadbeef", "x-timestamp": ts2, "x-nonce": nonce2 })).status,
  401
);

const oldTs = String(Math.floor(Date.now() / 1000) - 1000);
const nonce3 = "nonce-aaaa-3";
eq(
  "时间戳超出窗口 → 401",
  (await call({ "x-sign": sign("GET", "/panel/api/overview", oldTs, nonce3), "x-timestamp": oldTs, "x-nonce": nonce3 })).status,
  401
);

/* 同一个 nonce 用两次：第二次必须被拒（重放） */
const ts4 = String(Math.floor(Date.now() / 1000));
const nonce4 = "nonce-replay-1";
const sig4 = sign("GET", "/panel/api/overview", ts4, nonce4);
eq("首次使用 nonce → 200", (await call({ "x-sign": sig4, "x-timestamp": ts4, "x-nonce": nonce4 })).status, 200);
eq("重放同一 nonce → 401", (await call({ "x-sign": sig4, "x-timestamp": ts4, "x-nonce": nonce4 })).status, 401);

/* 路径绑死：签 A 路径拿去请求 B 路径必须失败 */
const ts5 = String(Math.floor(Date.now() / 1000));
const nonce5 = "nonce-path-1";
eq(
  "签名绑定路径（换路径 → 401）",
  (await call(
    { "x-sign": sign("GET", "/panel/api/overview", ts5, nonce5), "x-timestamp": ts5, "x-nonce": nonce5 },
    "/panel/api/accounts"
  )).status,
  401
);

/* body 进签名：带 body 的 POST 必须能过，改一个字节就必须过不了 */
const tsB = String(Math.floor(Date.now() / 1000));
const nonceB = "nonce-body-1";
const bodyJson = JSON.stringify({ name: "签名用例", fingerprintMode: "claude_code" });
eq(
  "带 body 的 POST 签名通过",
  (await fetch(base + "/panel/api/keys", {
    method: "POST",
    headers: {
      authorization: "Bearer " + ticket,
      "content-type": "application/json",
      "x-sign": sign("POST", "/panel/api/keys", tsB, nonceB, bodyJson),
      "x-timestamp": tsB,
      "x-nonce": nonceB
    },
    body: bodyJson
  })).status,
  200
);

const tsT = String(Math.floor(Date.now() / 1000));
const nonceT = "nonce-body-2";
eq(
  "body 被篡改 → 401（签名覆盖请求体）",
  (await fetch(base + "/panel/api/keys", {
    method: "POST",
    headers: {
      authorization: "Bearer " + ticket,
      "content-type": "application/json",
      "x-sign": sign("POST", "/panel/api/keys", tsT, nonceT, JSON.stringify({ name: "a" })),
      "x-timestamp": tsT,
      "x-nonce": nonceT
    },
    body: JSON.stringify({ name: "b" })
  })).status,
  401
);

/* /session 探活与登出从 1.27.0 起不再免鉴权、也不再免签名 ——
   前端曾经整段 /session 跳过签名：access 过期 → 探活 401 → 刷新成功 → 再探活 401 BAD_SIGNATURE */
const tsS = String(Math.floor(Date.now() / 1000));
const probeNoSign = await fetch(base + "/panel/api/session", { headers: { authorization: "Bearer " + ticket } });
eq("GET /session 不带签名 → 401", probeNoSign.status, 401);
eq("GET /session 不带签名 → BAD_SIGNATURE", ((await probeNoSign.json()) as { code: string }).code, "BAD_SIGNATURE");
const probeSigned = await fetch(base + "/panel/api/session", {
  headers: {
    authorization: "Bearer " + ticket,
    "x-sign": sign("GET", "/panel/api/session", tsS, "nc-session"),
    "x-timestamp": tsS,
    "x-nonce": "nc-session"
  }
});
eq("GET /session 带签名 → 200", probeSigned.status, 200);

/* 未知路由：/api 下给信封，其它 404 空 body */
eq("未知 /api 路径 → 404 信封", (await fetch(base + "/panel/api/nope", { headers: { authorization: "Bearer " + ticket, "x-sign": sign("GET", "/panel/api/nope", String(Math.floor(Date.now() / 1000)), "nc-404") , "x-timestamp": String(Math.floor(Date.now() / 1000)), "x-nonce": "nc-404" } })).status, 404);

/* 签名脚本：清单 + 带 hash 的地址 */
const manRes = await fetch(base + "/panel/api/preSign/manifest.json", { headers: { authorization: "Bearer " + ticket } });
const man = (await manRes.json()) as { url: string; ts: number; hash: string };
eq("清单 200", manRes.status, 200);
ok("清单给出带时间戳与 hash 的地址", /^\/panel\/api\/preSign\/\d+\/[a-f0-9]{16}\.js$/.test(man.url));

const scriptRes = await fetch(base + man.url, { headers: { authorization: "Bearer " + ticket } });
const script = await scriptRes.text();
eq("签名脚本 200", scriptRes.status, 200);
ok("脚本不含明文票据", !script.includes(ticket));
ok("脚本里没有明文 SHA 常量（0x428a2f98）", !script.toLowerCase().includes("428a2f98"));
ok("脚本挂载 __cgSign", script.includes("__cgSign"));
ok("脚本体积合理（>5KB，说明确实带了字节码）", script.length > 5000);

const staleRes = await fetch(base + "/panel/api/preSign/1/deadbeefdeadbeef.js", { headers: { authorization: "Bearer " + ticket } });
eq("过期地址 404", staleRes.status, 404);

/* pre.js 是固定入口 */
const preRes = await fetch(base + "/panel/_web/pre.js");
const pre = await preRes.text();
eq("pre.js 200（无需票据）", preRes.status, 200);
ok("pre.js 会去取清单", pre.includes("api/preSign/manifest.json"));
ok("pre.js 暴露 __cgPreReady", pre.includes("__cgPreReady"));

/* DELETE /session 也要签名 —— 否则登出打不进服务端，会话不会真的被吊销 */
const tsD = String(Math.floor(Date.now() / 1000));
eq("DELETE /session 不带签名 → 401", (await fetch(base + "/panel/api/session", { method: "DELETE", headers: { authorization: "Bearer " + ticket } })).status, 401);
eq("DELETE /session 带签名 → 200", (await fetch(base + "/panel/api/session", {
  method: "DELETE",
  headers: {
    authorization: "Bearer " + ticket,
    "x-sign": sign("DELETE", "/panel/api/session", tsD, "nc-logout"),
    "x-timestamp": tsD,
    "x-nonce": "nc-logout"
  }
})).status, 200);

console.log("\nPASS " + pass + "   FAIL " + fail);
await app.close();
/*
 * 不用 process.exit()：Windows 上从异步上下文里硬退会和 libuv 的
 * handle 关闭撞车（uv async.c 的断言），断言一挂退出码就是 127，
 * 表现为「断言全 PASS 但 npm run test:api 失败」。
 * 只设 exitCode，让事件循环自然排空。
 */
process.exitCode = fail === 0 ? 0 : 1;
