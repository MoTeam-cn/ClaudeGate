/**
 * 登录态：双令牌与静默续期。
 *
 * access 短（2 小时）、refresh 长（30 天）；前端拿 refresh 静默换 access，
 * 用户永远不用重新登录。这里验：
 *   1. 登录一次拿两张票
 *   2. refresh 能换出新 access，且新 access 真的能用
 *   3. refresh 不能当 access 用（类型是分开的）
 *   4. **消费即吊销**：用过的票立刻失效，重放只回 401 且不发新票（防无限刷新）
 *   5. **多设备**：两个会话各有一张票，换一个不影响另一个
 *   6. 登出后代次 +1，所有 refresh 立刻失效
 *   7. 存储层：消费后进已用名单，重放识别为 replay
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
 * 消费即吊销：换过就作废，立刻再来一次必须被拒，且**不能发出任何新票**。
 * 这条是「无限刷新」漏洞的回归测试 —— 之前在宽限期里重放会每次再发一张
 * 30 天票，等于旧票永久有效。
 */
const replay = await fetch(base + "/api/session/refresh", {
  method: "POST",
  headers: { "content-type": "application/json", authorization: "Bearer " + access },
  body: JSON.stringify({ refreshToken: refresh })
});
eq("旧 refresh 重放 → 401", replay.status, 401);
const replayBody = (await replay.json()) as { code: string; data: unknown };
eq("重放给 REFRESH_REPLAY", replayBody.code, "REFRESH_REPLAY");
eq("重放不返回票据", replayBody.data, null);
/* 带有效 access 也不行：不允许拿 access 换出新的长期票 */
eq(
  "旧 refresh + 有效 access 仍然 401",
  (
    await fetch(base + "/api/session/refresh", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer " + access },
      body: JSON.stringify({ refreshToken: refresh })
    })
  ).status,
  401
);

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
      body: JSON.stringify({ refreshToken: next.data.refreshToken })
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

console.log("=== 存储层 ===");
{
  const map = new Map<string, string>();
  const fake = {
    get: (k: string, fb?: string) => map.get(k) ?? fb,
    set: (k: string, v: string) => void map.set(k, v),
    remove: (k: string) => void map.delete(k)
  };
  const { createSettingsSessionStore } = await import("../src/session.ts");
  const store = createSettingsSessionStore(fake);
  store.registerJti("jti-a");
  eq("第一次消费 fresh", store.consumeJti("jti-a"), "fresh");
  eq("第二次是重放（消费即吊销）", store.consumeJti("jti-a"), "replay");
  eq("第三次还是重放", store.consumeJti("jti-a"), "replay");
  store.registerJti("jti-b");
  store.registerJti("jti-c");
  eq("登记是追加，不踢旧的", store.consumeJti("jti-b"), "fresh");
  eq("后来的票也还在", store.consumeJti("jti-c"), "fresh");
  eq("没登记过的票不认", store.consumeJti("jti-nope"), null);
  store.clearJtis();
  eq("清空后旧票作废", store.consumeJti("jti-b"), null);

  /* 老版本单张票要能平滑迁移进来，否则升级一次等于全员登出 */
  const legacyMap = new Map<string, string>([["sessionRefreshJti", "old-jti"]]);
  const legacyFake = {
    get: (k: string, fb?: string) => legacyMap.get(k) ?? fb,
    set: (k: string, v: string) => void legacyMap.set(k, v),
    remove: (k: string) => void legacyMap.delete(k)
  };
  const migrated = createSettingsSessionStore(legacyFake);
  eq("老票升级后仍然有效", migrated.consumeJti("old-jti"), "fresh");
  eq("迁移后清掉老键", legacyMap.has("sessionRefreshJti"), false);
}

console.log("=== 根路径 ===");
const root = await fetch(base + "/");
eq("GET / 404", root.status, 404);
eq("GET / 不带 body", (await root.text()).length, 0);

console.log("=== 登录口防爆破 ===");
{
  const st: number[] = [];
  for (let i = 0; i < 10; i++) {
    const r = await fetch(base + "/api/session", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ key: "wrong-" + i })
    });
    st.push(r.status);
  }
  eq("前 9 次错密钥 → 401", st.slice(0, 9).join(","), new Array(9).fill(401).join(","));
  eq("第 10 次 → 429", st[9], 429);

  /* 1.25.1：先验密钥 —— 正确的登录密钥永远能登，哪怕这个 IP 正在被限速 */
  const okLogin = await fetch(base + "/api/session", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ key: "session-test-admin" })
  });
  eq("限速期内正确密钥仍然 200（不会被锁在门外）", okLogin.status, 200);

  const blocked = await fetch(base + "/api/session", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ key: "wrong-again" })
  });
  eq("限速期内再猜错 → 429", blocked.status, 429);
  ok("带 retry-after", Number(blocked.headers.get("retry-after")) > 0);
  const bj = (await blocked.json()) as { code: string };
  eq("code TOO_MANY_ATTEMPTS", bj.code, "TOO_MANY_ATTEMPTS");
}

console.log("\nPASS " + pass + "   FAIL " + fail);
await app.close();
/* 只设 exitCode：process.exit() 在 Windows 上会和 libuv 的 handle 关闭撞车，
   断言一挂退出码就变 127 —— 表现为「断言全 PASS 但测试脚本失败」。 */
process.exitCode = fail === 0 ? 0 : 1;
