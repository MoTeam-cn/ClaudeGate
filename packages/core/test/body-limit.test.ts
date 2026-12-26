#!/usr/bin/env node
/**
 * 请求体上限（MAX_BODY_BYTES）。
 *
 * 以前：请求体超限 → readBody reject("request body too large") + req.destroy() →
 * dispatch 通用 catch 回 500 "internal error: request body too large"，socket 还被掐了，
 * 客户端只看到 socket hang up。用户看到的就是「500 + 请求日志 request body too large」。
 *
 * 现在：回 413（Anthropic: request_too_large；OpenAI: code=request_too_large），
 * 请求日志 outcome=blocked / blockReason=body_too_large，且响应真能送到客户端。
 * 默认上限跟 Anthropic 一致：128 MiB（2026-10-28 起从 32 MB 提到 128 MB）。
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
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "cg-bodylimit-"));
  dirs.push(d);
  return d;
}

const BASE_ENV: Record<string, string> = {
  PORT: "0",
  HOST: "127.0.0.1",
  SECRET: "bodylimit-test-secret",
  ADMIN_TOKEN: "bl-admin",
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
  const key = gw.keys.create({ name: "bl-key", fingerprintMode: "passthrough" });
  return { gw, port: addr.port, plaintext: key.plaintext };
}

const bigBody = (n: number) => ({
  model: "claude-opus-4-5",
  max_tokens: 16,
  messages: [{ role: "user", content: "x".repeat(n) }]
});

console.log("=== A. 默认上限 = 128 MiB（跟 Anthropic 一致） ===");
{
  const { gw } = await boot();
  eq("cfg.maxBodyBytes 默认 128 MiB", gw.cfg.maxBodyBytes, 128 * 1024 * 1024);
  await gw.close();
}

console.log("=== B. 超限 → 413 request_too_large（不是 500，也不是 socket hang up） ===");
{
  const { gw, port, plaintext } = await boot({ MAX_BODY_BYTES: "2000" });
  const r = await request(port, "/v1/messages", {
    method: "POST",
    headers: { "x-api-key": plaintext },
    raw: true,
    body: bigBody(3000)
  });
  eq("状态码 413", r.status, 413);
  const b = r.json as { type?: string; error?: { type?: string; message?: string } };
  eq("anthropic 错误体 type=error", b.type, "error");
  eq("error.type=request_too_large", b.error?.type, "request_too_large");
  ok("message 说明是 MAX_BODY_BYTES 超限", String(b.error?.message ?? "").includes("MAX_BODY_BYTES"), String(b.error?.message));
  ok("响应里带 request_id", typeof (r.json as { request_id?: string }).request_id === "string");

  /* 请求日志：outcome=blocked / blockReason=body_too_large，不是 outcome=error */
  await new Promise((res) => setTimeout(res, 200));
  const paged = gw.logs.queryRequests({ limit: 5 }) as unknown as { rows: Array<Record<string, unknown>> };
  const row = paged.rows.find((x) => x.path === "/v1/messages") ?? paged.rows[0] ?? {};
  eq("请求日志 status=413", row.status, 413);
  eq("请求日志 outcome=blocked", row.outcome, "blocked");
  eq("请求日志 blockReason=body_too_large", row.blockReason, "body_too_large");
  ok("请求日志 blockDetail 带上限", String(row.blockDetail ?? "").includes("MAX_BODY_BYTES"), String(row.blockDetail));

  /* 413 之后网关还活着：小请求照常 */
  const alive = await request(port, "/v1/models", { headers: { "x-api-key": plaintext } });
  eq("超限请求之后 /v1/models 仍 200", alive.status, 200);

  /* 未超限的请求不会被 413 挡下（会继续走到号池 → 这里只断言不是 413） */
  const small = await request(port, "/v1/messages", {
    method: "POST",
    headers: { "x-api-key": plaintext },
    body: bigBody(10)
  });
  ok("未超限的小请求不会被 413 挡下", small.status !== 413, "status=" + small.status);
  await gw.close();
}

console.log("=== C. OpenAI 路径同样是 413（openai 错误体） ===");
{
  const { gw, port, plaintext } = await boot({ MAX_BODY_BYTES: "2000" });
  const r = await request(port, "/v1/chat/completions", {
    method: "POST",
    headers: { "x-api-key": plaintext },
    raw: true,
    body: { model: "claude-opus-4-5", messages: [{ role: "user", content: "x".repeat(3000) }] }
  });
  eq("openai 路径超限 → 413", r.status, 413);
  const b = r.json as { error?: { type?: string; code?: string; message?: string } };
  eq("openai error.type=invalid_request_error", b.error?.type, "invalid_request_error");
  eq("openai error.code=request_too_large", b.error?.code, "request_too_large");
  ok("openai message 带 MAX_BODY_BYTES", String(b.error?.message ?? "").includes("MAX_BODY_BYTES"));
  await gw.close();
}

console.log("");
console.log("PASS " + pass + "   FAIL " + fail);
for (const d of dirs) {
  try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* ignore */ }
}
process.exitCode = fail === 0 ? 0 : 1;
