/**
 * 登录态：双令牌与静默续期。
 *
 * access 短（2 小时）、refresh 长（30 天）；前端拿 refresh 静默换 access，
 * 用户永远不用重新登录。这里验四件事：
 *   1. 登录一次拿两张票
 *   2. refresh 能换出新 access，且新 access 真的能用
 *   3. refresh 不能当 access 用（类型是分开的）
 *   4. 登出后代次 +1，refresh 立刻失效
 */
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

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "cg-session-"));
const runtime = createRuntime({
  PORT: "0",
  HOST: "127.0.0.1",
  DATA_DIR: dataDir,
  SECRET: "session-test-secret",
  ADMIN_TOKEN: "session-test-admin",
  SIGN_MODE: "off",
  IP_CHECK: "off",
  TOKEN_AUTO_REFRESH: "off",
  LOG_LEVEL: "error",
  CG_ENV_FILE: ""
});
const app = createApp(runtime);
await app.listen({ port: 0, host: "127.0.0.1" });
const base = "http://127.0.0.1:" + (app.server.address() as AddressInfo).port;

console.log("=== 双令牌 ===");

const login = await fetch(base + "/api/session", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ key: "session-test-admin" })
});
const payload = (await login.json()) as {
  data: { token: string; expiresAt: number; refreshToken: string; refreshExpiresAt: number; ttl: number };
};
eq("登录 200", login.status, 200);
ok("拿到 access", typeof payload.data.token === "string" && payload.data.token.length > 20);
ok("拿到 refresh", typeof payload.data.refreshToken === "string" && payload.data.refreshToken.startsWith("r1."));
ok("access 短于 refresh", payload.data.expiresAt < payload.data.refreshExpiresAt);
ok("access TTL 是 2 小时", payload.data.ttl === 7200, String(payload.data.ttl));

const access = payload.data.token;
const refresh = payload.data.refreshToken;

eq("access 能访问受保护接口", (await fetch(base + "/api/overview", { headers: { authorization: "Bearer " + access } })).status, 200);

const refreshed = await fetch(base + "/api/session/refresh", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ refreshToken: refresh })
});
const next = (await refreshed.json()) as { data: { token: string; refreshToken: string } };
eq("refresh 换票 200", refreshed.status, 200);
ok("换出新的 access", next.data.token !== access);
ok("换出新的 refresh（滚动）", next.data.refreshToken !== refresh);
eq(
  "新 access 可用",
  (await fetch(base + "/api/overview", { headers: { authorization: "Bearer " + next.data.token } })).status,
  200
);

/* 一次性：同一张 refresh 第二次必须失败 */
eq(
  "旧 refresh 第二次使用 → 401（一次性）",
  (
    await fetch(base + "/api/session/refresh", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ refreshToken: refresh })
    })
  ).status,
  401
);

eq(
  "refresh 不能当 access 用",
  (await fetch(base + "/api/overview", { headers: { authorization: "Bearer " + refresh } })).status,
  401
);
eq(
  "access 不能当 refresh 用",
  (
    await fetch(base + "/api/session/refresh", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ refreshToken: access })
    })
  ).status,
  401
);

console.log("=== 登出 ===");
await fetch(base + "/api/session", { method: "DELETE", headers: { authorization: "Bearer " + next.data.token } });
eq(
  "登出后 refresh 立刻失效",
  (
    await fetch(base + "/api/session/refresh", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ refreshToken: next.data.refreshToken })
    })
  ).status,
  401
);

console.log("=== 根路径 ===");
const root = await fetch(base + "/");
eq("GET / 404", root.status, 404);
eq("GET / 不带 body", (await root.text()).length, 0);

console.log("\nPASS " + pass + "   FAIL " + fail);
await app.close();
process.exit(fail === 0 ? 0 : 1);
