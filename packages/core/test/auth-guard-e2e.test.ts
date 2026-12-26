#!/usr/bin/env node
/**
 * 认证失败风控 e2e（1.25.1 语义）：真的起网关，拿错 key 打到被限速。
 *
 * 钉死这几件事：
 *   · **有效 key 永远直接通过** —— 哪怕这个 IP 正处在限速期（Docker 里全是 172.17.0.1）
 *   · 失败到阈值 → 该 IP 的失败请求 429 + retry-after；再失败继续 429
 *   · 限速期内的失败请求不逐条写日志；踩线那条 blocked 落库
 *   · 认证失败不进「请求链路」（metrics.traces）
 *   · 限速到期 / 面板解封 / AUTH_GUARD=off 都能恢复
 *   · AUTH_GUARD_DELAY_MS：限速期的失败请求会被延迟，有效 key 不延迟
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
  AUTH_GUARD_DELAY_MS: "0"
};

async function boot(over: Record<string, string> = {}) {
  const gw = createGateway({ ...BASE_ENV, DATA_DIR: tmp(), ...over } as never);
  const addr = await gw.listen(0, "127.0.0.1");
  const key = gw.keys.create({ name: "e2e-key", fingerprintMode: "passthrough" });
  return { gw, port: addr.port, plaintext: key.plaintext };
}

/* Docker 里所有来源都是 172.17.0.1：下面所有请求都带这个 XFF，模拟真实拓扑 */
const DOCKER_IP = "172.17.0.1";
const wrong = (port: number, ip = DOCKER_IP) =>
  request(port, "/v1/models", {
    headers: { "x-api-key": "sk-gw-wrong-key-000000000000000000000000", "x-forwarded-for": ip }
  });
const good = (port: number, key: string, ip = DOCKER_IP) =>
  request(port, "/v1/models", {
    headers: { "x-api-key": key, "x-forwarded-for": ip }
  });
const admin = (port: number, action: string) =>
  request(port, "/admin/api?action=" + action + "&key=guard-admin", { method: "GET" });

console.log("=== A. 172.17.0.1 共享 IP：只限速失败请求，有效 key 照样 200 ===");
{
  const { gw, port, plaintext } = await boot();

  eq("没带 key → 401", (await request(port, "/v1/models", { headers: { "x-forwarded-for": DOCKER_IP } })).status, 401);
  eq("错 key（第 2 次）→ 401", (await wrong(port)).status, 401);

  const third = await wrong(port);
  eq("第 3 次失败 → 429", third.status, 429);
  eq("429 带 retry-after", third.headers["retry-after"], "2");
  const body = third.json as { error?: { code?: string; type?: string } };
  eq("错误码 auth_guard_limited", body.error?.code, "auth_guard_limited");
  eq("错误类型 rate_limit_error", body.error?.type, "rate_limit_error");

  /* 关键：同一个 172.17.0.1 带有效 key 必须照常 200 —— 风控不参与成功请求 */
  eq("限速期内，同 IP 有效 key 仍然 200", (await good(port, plaintext)).status, 200);
  eq("限速期内，换 IP 的错 key 仍是 429（该 IP 在限速期）", (await wrong(port)).status, 429);
  eq("换 IP 的有效 key 不受影响", (await good(port, plaintext, "9.9.9.9")).status, 200);

  const snap = JSON.parse((await admin(port, "security.auth")).text) as {
    data: { blocked: Array<{ ip: string; failures: number; strikes: number }>; blockedHits: number; blockedTotal: number; enabled: boolean };
  };
  eq("snapshot: enabled", snap.data.enabled, true);
  eq("snapshot: 限速 1 个 IP", snap.data.blocked.length, 1);
  eq("snapshot: 限速的是 172.17.0.1", snap.data.blocked[0]?.ip, DOCKER_IP);
  eq("snapshot: failures=3", snap.data.blocked[0]?.failures, 3);
  eq("snapshot: strikes=1", snap.data.blocked[0]?.strikes, 1);
  eq("snapshot: blockedHits=2（踩线 1 + 限速期内 1）", snap.data.blockedHits, 2);
  eq("snapshot: blockedTotal=1", snap.data.blockedTotal, 1);

  /* 认证失败不进请求链路；成功的请求照常进 */
  const traces = gw.metrics.snapshot().traces;
  eq("请求链路里没有「未认证」", traces.some((t) => t.key === "未认证"), false);
  eq("成功的请求仍在链路里", traces.some((t) => t.key === "e2e-key"), true);

  /* 请求日志：2 条 401 + 1 条踩线 blocked + 2 条有效 200 = 5；
     限速期内那条失败（429）不逐条落库 */
  const logs = gw.logs.queryRequests({ limit: 50 });
  eq("请求日志条数", logs.total, 5);
  const blockedRows = logs.rows.filter((r) => r.outcome === "blocked");
  eq("只有 1 条 blocked 落库", blockedRows.length, 1);
  eq("blocked 行状态 429", blockedRows[0]?.status, 429);
  eq("blocked 行 blockReason=auth_guard", blockedRows[0]?.blockReason, "auth_guard");
  eq("有效 key 的 2 条都落库了", logs.rows.filter((r) => r.outcome === "ok").length, 2);

  /* 到期自动解除 */
  await sleep(2200);
  eq("限速到期后，有效 key 照常 200", (await good(port, plaintext)).status, 200);
  eq("限速到期后，错 key 回到 401（重新计数）", (await wrong(port)).status, 401);

  console.log("=== B. 面板解封 ===");
  await wrong(port);
  await wrong(port);
  eq("再次踩线（第 2 档，时长翻倍）", (await wrong(port)).status, 429);
  const un = await request(port, "/admin/api?action=security.auth.unblock&key=guard-admin", {
    method: "POST",
    headers: { "x-admin-token": "guard-admin" },
    body: { ip: DOCKER_IP }
  });
  eq("解封接口 200", un.status, 200);
  eq("解封后错 key 回到 401", (await wrong(port)).status, 401);
  eq("解封后有效 key 仍然 200", (await good(port, plaintext)).status, 200);
  const snap2 = JSON.parse((await admin(port, "security.auth")).text) as { data: { blocked: unknown[] } };
  eq("解封后名单为空", snap2.data.blocked.length, 0);

  console.log("=== C. AUTH_GUARD=off 逃生口（热改） ===");
  applyRuntimeSettings(gw.cfg, { authGuard: "false" });
  eq("关掉后错 key 回到 401", (await wrong(port)).status, 401);
  eq("关掉后连错 5 次也不限速", (await wrong(port)).status, 401);
  applyRuntimeSettings(gw.cfg, { authGuard: "true" });

  await gw.close();
}

console.log("=== D. AUTH_GUARD=off 启动时就不装闸 ===");
{
  const { gw, port } = await boot({ AUTH_GUARD: "off" });
  let all401 = true;
  for (let i = 0; i < 6; i++) if ((await wrong(port)).status !== 401) all401 = false;
  eq("关闭时连错 6 次全是 401", all401, true);
  const snap = JSON.parse((await admin(port, "security.auth")).text) as { data: { enabled: boolean } };
  eq("snapshot.enabled=false", snap.data.enabled, false);
  await gw.close();
}

console.log("=== E. 限速期内的失败会被延迟，有效 key 不延迟 ===");
{
  const { gw, port, plaintext } = await boot({ AUTH_GUARD_DELAY_MS: "150" });
  await wrong(port);
  await wrong(port);
  await wrong(port); // 踩线：这一次也延迟
  const t0 = Date.now();
  const slow = await wrong(port);
  const elapsed = Date.now() - t0;
  eq("限速期内失败请求仍是 429", slow.status, 429);
  ok("失败请求被延迟（>=140ms）", elapsed >= 140, "elapsed=" + elapsed + "ms");

  const t1 = Date.now();
  const fast = await good(port, plaintext);
  const fastElapsed = Date.now() - t1;
  eq("同 IP 有效 key 照常 200", fast.status, 200);
  ok("有效 key 不被延迟（<140ms）", fastElapsed < 140, "elapsed=" + fastElapsed + "ms");

  await gw.close();
}

console.log("\nPASS " + pass + "   FAIL " + fail);
process.exitCode = fail === 0 ? 0 : 1;
