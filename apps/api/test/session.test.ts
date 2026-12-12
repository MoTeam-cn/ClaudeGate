/**
 * 登录态：双令牌与静默续期。
 *
 * access 短（2 小时）、refresh 长（30 天）；前端拿 refresh 静默换 access，
 * 用户永远不用重新登录。这里验：
 *   1. 登录一次拿两张票
 *   2. refresh 能换出新 access，且新 access 真的能用
 *   3. refresh 不能当 access 用（类型是分开的）
 *   4. **宽限期**：刚换过的票 10 分钟内再来一次仍然放行（响应丢了/抢票）
 *   5. **多设备**：两个会话各有一张票，换一个不影响另一个
 *   6. 登出后代次 +1，所有 refresh 立刻失效
 *   7. 宽限期关闭时，用过的票立刻作废（存储层单测）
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

/*
 * 宽限期：刚换过的票立刻再来一次仍然放行。
 * 这不是放松「一次性」—— 单张票在宽限期后彻底作废（见下面的存储层单测），
 * 这里只承认一个现实：换票成功但响应没送到客户端时，客户端手里还是旧票，
 * 直接 401 等于一次网络抖动就把人登出。
 */
const graceRetry = await fetch(base + "/api/session/refresh", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ refreshToken: refresh })
});
const graceBody = (await graceRetry.json()) as { data: { token: string; refreshToken: string; recovered: boolean } };
eq("旧 refresh 宽限期内重放 → 200", graceRetry.status, 200);
eq("标记为宽限放行", graceBody.data.recovered, true);
ok("宽限放行也给新票", graceBody.data.token !== next.data.token);

/* 多设备：再登录一次，两张票都能各自换 —— 以前这里会把前一个踢死 */
console.log("=== 多设备 ===");
const login2 = await fetch(base + "/api/session", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ key: "session-test-admin" })
});
const dev2 = (await login2.json()) as { data: { token: string; refreshToken: string } };
eq("第二次登录 200", login2.status, 200);
eq(
  "第一个会话的票仍然能用（不再互相踢）",
  (
    await fetch(base + "/api/session/refresh", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ refreshToken: graceBody.data.refreshToken })
    })
  ).status,
  200
);
eq(
  "第二个会话的票也能用",
  (
    await fetch(base + "/api/session/refresh", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ refreshToken: dev2.data.refreshToken })
    })
  ).status,
  200
);

eq(
  "refresh 不能当 access 用",
  (await fetch(base + "/api/overview", { headers: { authorization: "Bearer " + refresh } })).status,
  401
);
const notRefresh = await fetch(base + "/api/session/refresh", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ refreshToken: access })
});
eq("access 不能当 refresh 用", notRefresh.status, 401);
eq("拒绝时给出区分得开的 code", ((await notRefresh.json()) as { code: string }).code, "REFRESH_INVALID");

console.log("=== 登出 ===");
await fetch(base + "/api/session", { method: "DELETE", headers: { authorization: "Bearer " + next.data.token } });
eq(
  "登出后所有 refresh 立刻失效（代次 +1）",
  (
    await fetch(base + "/api/session/refresh", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ refreshToken: next.data.refreshToken })
    })
  ).status,
  401
);

console.log("=== 存储层：宽限期关闭 ===");
{
  const map = new Map<string, string>();
  const fake = {
    get: (k: string, fb?: string) => map.get(k) ?? fb,
    set: (k: string, v: string) => void map.set(k, v),
    remove: (k: string) => void map.delete(k)
  };
  const { createSettingsSessionStore } = await import("../src/session.ts");
  const strict = createSettingsSessionStore(fake, { graceSec: 0 });
  strict.registerJti("jti-a");
  eq("第一次消费 fresh", strict.consumeJti("jti-a"), "fresh");
  eq("宽限期关闭时第二次不认", strict.consumeJti("jti-a"), null);
  strict.registerJti("jti-b");
  strict.registerJti("jti-c");
  eq("登记是追加，不踢旧的", strict.consumeJti("jti-b"), "fresh");
  eq("后来的票也还在", strict.consumeJti("jti-c"), "fresh");

  /* 老版本单张票要能平滑迁移进来，否则升级一次等于全员登出 */
  const legacyMap = new Map<string, string>([["sessionRefreshJti", "old-jti"]]);
  const legacyFake = {
    get: (k: string, fb?: string) => legacyMap.get(k) ?? fb,
    set: (k: string, v: string) => void legacyMap.set(k, v),
    remove: (k: string) => void legacyMap.delete(k)
  };
  const migrated = createSettingsSessionStore(legacyFake, { graceSec: 0 });
  eq("老票升级后仍然有效", migrated.consumeJti("old-jti"), "fresh");
  eq("迁移后清掉老键", legacyMap.has("sessionRefreshJti"), false);
}

console.log("=== 根路径 ===");
const root = await fetch(base + "/");
eq("GET / 404", root.status, 404);
eq("GET / 不带 body", (await root.text()).length, 0);

console.log("\nPASS " + pass + "   FAIL " + fail);
await app.close();
/* 只设 exitCode：process.exit() 在 Windows 上会和 libuv 的 handle 关闭撞车，
   断言一挂退出码就变 127 —— 表现为「断言全 PASS 但测试脚本失败」。 */
process.exitCode = fail === 0 ? 0 : 1;
