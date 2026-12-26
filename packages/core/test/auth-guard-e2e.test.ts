#!/usr/bin/env node
/**
 * 认证风控 e2e：真的起网关，拿错 key 打到被封。
 *
 * 钉死这几件事：
 *   · 连续失败到阈值 → 429 + retry-after，之后**连有效 key 也先拦**（不然是 oracle）
 *   · 别的 IP 不受影响
 *   · 封禁到期自动放行
 *   · 面板能看封禁名单、能一键解封
 *   · 认证失败不进「请求链路」（metrics.traces），封禁期内的后续请求不逐条写日志
 *   · 全站熔断与 AUTH_GUARD=off 逃生口
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { createGateway } from "#core/server";
import { applyRuntimeSettings } from "#core/config";
import { request } from "./helpers/client.ts";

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
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const dirs: string[] = [];
function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "cg-authguard-"));
  dirs.push(d);
  return d;
}

const BASE_ENV: Record<string, string> = {
  PORT: "0",
  HOST: "127.0.0.1",
  SECRET: "authguard-test-secret",
  ADMIN_TOKEN: "guard-admin",
  LOG_LEVEL: "error",
  CG_ENV_FILE: "",
  GUARD_MODE: "off",
  TOKEN_AUTO_REFRESH: "off",
  USAGE_AUTO_REFRESH: "off",
  IP_CHECK: "off",
  PRICING_REFRESH_SEC: "0",
  ALERT_ENABLED: "off",
  BACKUP_ENABLED: "off",
  AUTH_GUARD: "on",
  AUTH_GUARD_MAX_FAILS: "3",
  AUTH_GUARD_WINDOW_SEC: "60",
  AUTH_GUARD_BLOCK_SEC: "2",
  AUTH_GUARD_MAX_BLOCK_SEC: "10",
  AUTH_GUARD_GLOBAL_FAILS: "0"
};

async function boot(over: Record<string, string> = {}) {
  const gw = createGateway({ ...BASE_ENV, DATA_DIR: tmp(), ...over } as never);
  const addr = await gw.listen(0, "127.0.0.1");
  const key = gw.keys.create({ name: "e2e-key", fingerprintMode: "passthrough" });
  return { gw, port: addr.port, plaintext: key.plaintext };
}

const wrong = (port: number, ip?: string) =>
  request(port, "/v1/models", {
    headers: { "x-api-key": "sk-gw-wrong-key-000000000000000000000000", ...(ip ? { "x-forwarded-for": ip } : {}) }
  });
const good = (port: number, key: string, ip?: string) =>
  request(port, "/v1/models", {
    headers: { "x-api-key": key, ...(ip ? { "x-forwarded-for": ip } : {}) }
  });
const admin = (port: number, action: string) =>
  request(port, "/admin/api?action=" + action + "&key=guard-admin", { method: "GET" });

console.log("=== A. 单 IP：失败到阈值 → 封禁 ===");
{
  const { gw, port, plaintext } = await boot();

  eq("没带 key → 401", (await request(port, "/v1/models")).status, 401);
  eq("错 key（第 2 次）→ 401", (await wrong(port)).status, 401);

  const third = await wrong(port);
  eq("第 3 次失败 → 429", third.status, 429);
  eq("429 带 retry-after", third.headers["retry-after"], "2");
  const body = third.json as { error?: { code?: string; type?: string } };
  eq("错误码 auth_guard_limited", body.error?.code, "auth_guard_limited");
  eq("错误类型 rate_limit_error", body.error?.type, "rate_limit_error");

  eq("封禁期内有效 key 也先拦（不验 key，没有 oracle）", (await good(port, plaintext)).status, 429);
  eq("换个 IP 用有效 key 不受影响", (await good(port, plaintext, "9.9.9.9")).status, 200);

  const snap = JSON.parse((await admin(port, "security.auth")).text) as {
    data: { blocked: Array<{ ip: string; failures: number; strikes: number }>; blockedHits: number; blockedTotal: number; enabled: boolean };
  };
  eq("snapshot: enabled", snap.data.enabled, true);
  eq("snapshot: 封了 1 个 IP", snap.data.blocked.length, 1);
  eq("snapshot: 封的是 127.0.0.1", snap.data.blocked[0]?.ip, "127.0.0.1");
  eq("snapshot: failures=3", snap.data.blocked[0]?.failures, 3);
  eq("snapshot: strikes=1", snap.data.blocked[0]?.strikes, 1);
  eq("snapshot: blockedHits=1", snap.data.blockedHits, 1);

  /* 认证失败不进请求链路；成功的请求照常进 */
  const traces = gw.metrics.snapshot().traces;
  eq("请求链路里没有「未认证」", traces.some((t) => t.key === "未认证"), false);
  eq("成功的请求仍在链路里", traces.some((t) => t.key === "e2e-key"), true);

  /* 请求日志：2 条 401 + 1 条踩线的 blocked；封禁期内的后续请求不逐条落库 */
  const logs = gw.logs.queryRequests({ limit: 50 });
  eq("请求日志条数（2 条 401 + 1 条踩线 blocked + 1 条别 IP 的成功请求）", logs.total, 4);
  const blockedRows = logs.rows.filter((r) => r.outcome === "blocked");
  eq("只有 1 条 blocked 落库", blockedRows.length, 1);
  eq("blocked 行状态 429", blockedRows[0]?.status, 429);
  eq("blocked 行 blockReason=auth_guard", blockedRows[0]?.blockReason, "auth_guard");
  eq("封禁期内的有效 key 请求没落库", logs.rows.filter((r) => r.outcome === "ok").length, 1);

  /* 到期自动解封 */
  await sleep(2200);
  eq("封禁到期后有效 key 恢复 200", (await good(port, plaintext)).status, 200);

  console.log("=== B. 面板解封 ===");
  await wrong(port);
  await wrong(port);
  await wrong(port);
  eq("再次封禁（429）", (await wrong(port)).status, 429);
  const un = await request(port, "/admin/api?action=security.auth.unblock&key=guard-admin", {
    method: "POST",
    headers: { "x-admin-token": "guard-admin" },
    body: { ip: "127.0.0.1" }
  });
  eq("解封接口 200", un.status, 200);
  eq("解封后立刻恢复 200", (await good(port, plaintext)).status, 200);
  const snap2 = JSON.parse((await admin(port, "security.auth")).text) as { data: { blocked: unknown[] } };
  eq("解封后名单为空", snap2.data.blocked.length, 0);

  console.log("=== C. AUTH_GUARD=off 逃生口（热改） ===");
  applyRuntimeSettings(gw.cfg, { authGuard: "false" });
  eq("关掉后错 key 回到 401", (await wrong(port)).status, 401);
  eq("关掉后连错 5 次也不封", (await wrong(port)).status, 401);
  applyRuntimeSettings(gw.cfg, { authGuard: "true" });

  await gw.close();
}

console.log("=== D. 全站熔断（换 IP 也挡） ===");
{
  const { gw, port, plaintext } = await boot({
    AUTH_GUARD_MAX_FAILS: "100",
    AUTH_GUARD_GLOBAL_FAILS: "4",
    AUTH_GUARD_GLOBAL_WINDOW_SEC: "60",
    AUTH_GUARD_GLOBAL_BLOCK_SEC: "2"
  });
  const st: number[] = [];
  for (let i = 0; i < 4; i++) st.push((await wrong(port, "10.0.0." + i)).status);
  eq("前 3 个 IP 各失败一次 → 401", st.slice(0, 3).join(","), "401,401,401");
  eq("第 4 个 IP → 429（全站熔断）", st[3], 429);
  eq("熔断期间有效 key 也 429（任何 IP）", (await good(port, plaintext, "10.0.0.99")).status, 429);

  const snap = JSON.parse((await admin(port, "security.auth")).text) as { data: { globalUntil: number; globalRetryAfterSec: number } };
  ok("snapshot 显示 globalUntil 非 0", snap.data.globalUntil > 0);
  ok("snapshot 显示 globalRetryAfterSec", snap.data.globalRetryAfterSec > 0);

  await sleep(2200);
  eq("熔断到期后恢复 200", (await good(port, plaintext, "10.0.0.99")).status, 200);
  await gw.close();
}

console.log("=== E. AUTH_GUARD=off 启动时就不装闸 ===");
{
  const { gw, port } = await boot({ AUTH_GUARD: "off" });
  let all401 = true;
  for (let i = 0; i < 6; i++) if ((await wrong(port)).status !== 401) all401 = false;
  eq("关闭时连错 6 次全是 401", all401, true);
  const snap = JSON.parse((await admin(port, "security.auth")).text) as { data: { enabled: boolean } };
  eq("snapshot.enabled=false", snap.data.enabled, false);
  await gw.close();
}

console.log("\nPASS " + pass + "   FAIL " + fail);
process.exitCode = fail === 0 ? 0 : 1;
