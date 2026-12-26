#!/usr/bin/env node
/**
 * 鉴权失败 = 统一延迟 + 404（1.26.0）。
 *
 * 不再有限速器/封禁/计数：错 key 只会被拖 2 秒，然后回一个和「路径不存在」一样的 404。
 * 这里钉死：
 *   · 默认延迟 2000ms，状态码 404，anthropic / openai 两种错误体
 *   · 有效 key 不被延迟（正常调用不受影响）
 *   · 连续错 20 次也不会有 429（没有限速状态）
 *   · AUTH_FAIL_STATUS=401 能恢复旧的 401 行为
 *   · AUTH_FAIL_DELAY_MS=0 关闭延迟
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { createGateway } from "#core/server";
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

const dirs: string[] = [];
function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "cg-authfail-"));
  dirs.push(d);
  return d;
}

const BASE_ENV: Record<string, string> = {
  PORT: "0",
  HOST: "127.0.0.1",
  SECRET: "authfail-test-secret",
  ADMIN_TOKEN: "af-admin",
  LOG_LEVEL: "error",
  CG_ENV_FILE: "",
  GUARD_MODE: "off",
  TOKEN_AUTO_REFRESH: "off",
  USAGE_AUTO_REFRESH: "off",
  IP_CHECK: "off",
  PRICING_REFRESH_SEC: "0",
  ALERT_ENABLED: "off",
  BACKUP_ENABLED: "off"
};

async function boot(over: Record<string, string> = {}) {
  const gw = createGateway({ ...BASE_ENV, DATA_DIR: tmp(), ...over } as never);
  const addr = await gw.listen(0, "127.0.0.1");
  const key = gw.keys.create({ name: "af-key", fingerprintMode: "passthrough" });
  return { gw, port: addr.port, plaintext: key.plaintext };
}

const wrong = (port: number, p = "/v1/messages") =>
  request(port, p, { method: "POST", headers: { "x-api-key": "sk-gw-wrong-key-000000000000000000000000" }, body: {} });

console.log("=== A. 默认：错 key → 等 2 秒 → 404（不是 401） ===");
{
  const { gw, port, plaintext } = await boot();

  const t0 = Date.now();
  const bad = await wrong(port);
  const elapsed = Date.now() - t0;
  eq("错 key → 404", bad.status, 404);
  ok("延迟约 2 秒（>=1900ms）", elapsed >= 1900, "elapsed=" + elapsed + "ms");
  ok("延迟不超过 3 秒", elapsed < 3000, "elapsed=" + elapsed + "ms");
  const body = bad.json as { type?: string; error?: { type?: string; message?: string } };
  eq("anthropic 404 错误体 type=error", body.type, "error");
  eq("错误类型 not_found_error", body.error?.type, "not_found_error");
  eq("文案只说 Not found（不泄露鉴权失败）", body.error?.message, "Not found");
  ok("响应里没有 authentication_error 字样", !bad.text.includes("authentication_error"));

  /* 没带 key 也一样（统一） */
  const t1 = Date.now();
  const none = await request(port, "/v1/messages", { method: "POST", headers: {}, body: {} });
  const noneElapsed = Date.now() - t1;
  eq("没带 key → 404", none.status, 404);
  ok("没带 key 同样延迟 2 秒", noneElapsed >= 1900, "elapsed=" + noneElapsed + "ms");

  /* 有效 key 不延迟 */
  const t2 = Date.now();
  const good = await request(port, "/v1/models", { headers: { "x-api-key": plaintext } });
  const goodElapsed = Date.now() - t2;
  eq("有效 key 照常 200", good.status, 200);
  ok("有效 key 不被延迟（<1000ms）", goodElapsed < 1000, "elapsed=" + goodElapsed + "ms");

  await gw.close();
}

console.log("=== B. openai 路径也回 404（openai 形状） ===");
{
  const { gw, port } = await boot({ AUTH_FAIL_DELAY_MS: "0" });
  const r = await wrong(port, "/v1/chat/completions");
  eq("openai 路径错 key → 404", r.status, 404);
  const b = r.json as { error?: { type?: string; code?: string } };
  eq("openai 错误体 code=not_found", b.error?.code, "not_found");
  eq("openai 错误体 type=invalid_request_error", b.error?.type, "invalid_request_error");
  await gw.close();
}

console.log("=== C. 没有限速：连错 20 次全是 404，没有 429 ===");
{
  const { gw, port } = await boot({ AUTH_FAIL_DELAY_MS: "0" });
  let all404 = true;
  for (let i = 0; i < 20; i++) {
    const r = await wrong(port);
    if (r.status !== 404) all404 = false;
  }
  ok("连续 20 次错 key 都是 404（没有封禁/限速）", all404);
  await gw.close();
}

console.log("=== D. AUTH_FAIL_STATUS=401 恢复旧行为；AUTH_FAIL_DELAY_MS=0 关闭延迟 ===");
{
  const { gw, port } = await boot({ AUTH_FAIL_STATUS: "401", AUTH_FAIL_DELAY_MS: "0" });
  const t0 = Date.now();
  const r = await wrong(port);
  eq("AUTH_FAIL_STATUS=401 → 401", r.status, 401);
  const b = r.json as { error?: { type?: string } };
  eq("401 错误类型 authentication_error", b.error?.type, "authentication_error");
  ok("AUTH_FAIL_DELAY_MS=0 → 不延迟（<1000ms）", Date.now() - t0 < 1000, "elapsed=" + (Date.now() - t0) + "ms");
  await gw.close();
}

console.log("=== E. 自定义延迟（AUTH_FAIL_DELAY_MS=300） ===");
{
  const { gw, port } = await boot({ AUTH_FAIL_DELAY_MS: "300" });
  const t0 = Date.now();
  const r = await wrong(port);
  const elapsed = Date.now() - t0;
  eq("仍是 404", r.status, 404);
  ok("延迟约 300ms（>=280ms）", elapsed >= 280, "elapsed=" + elapsed + "ms");
  ok("不超过 1500ms", elapsed < 1500, "elapsed=" + elapsed + "ms");
  await gw.close();
}

console.log("\nPASS " + pass + "   FAIL " + fail);
process.exitCode = fail === 0 ? 0 : 1;
