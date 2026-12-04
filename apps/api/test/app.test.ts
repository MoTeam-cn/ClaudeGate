#!/usr/bin/env node
/**
 * Fastify 路由层的端到端测试。
 *
 * 这一份验的不是 core（core 有 163 项），而是「core 挂到 Fastify 上之后行为没变」：
 *   - 路由真在 Fastify 手里（404 是 Fastify 的 JSON，不是 core 的）
 *   - SSE 穿过 Fastify 仍然是**真流式**，不是攒完再发
 *   - 指纹头照样注进上游请求
 *   - 鉴权、非流式 JSON 通道都正常
 *
 * 运行：node --experimental-strip-types apps/api/test/app.test.ts
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { fileURLToPath } from "node:url";

import { createRuntime } from "@claudegate/core/src/server.ts";
import { createMockUpstream } from "@claudegate/core/test/helpers/mock-upstream.ts";
import type { AddressInfo } from "node:net";

import { createApp } from "../src/app.ts";

let pass = 0;
let fail = 0;
const failures: string[] = [];
function ok(name: string, cond: boolean, detail?: string): void {
  if (cond) { pass++; console.log("  PASS  " + name); }
  else { fail++; const line = name + (detail ? " :: " + detail : ""); failures.push(line); console.log("  FAIL  " + line); }
}
function eq(name: string, a: unknown, b: unknown): void {
  ok(name, a === b, "expected=" + JSON.stringify(b) + " actual=" + JSON.stringify(a));
}

const REPO_ROOT = fileURLToPath(new URL("../../..", import.meta.url));

const watchdog = setTimeout(() => { console.log("\n!! 超时"); process.exit(3); }, 60000);

/* ================= 假上游 ================= */
const upstream = createMockUpstream();
const upPort = await upstream.listen();

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "cg-api-"));
const runtime = createRuntime({
  PORT: "0",
  HOST: "127.0.0.1",
  DATA_DIR: dataDir,
  SECRET: "api-test-secret",
  ADMIN_TOKEN: "api-test-admin",
  UPSTREAM_BASE: "http://127.0.0.1:" + upPort,
  GUARD_MODE: "strict",
  STEGO_MODE: "block",
  IDENTITY_MODE: "off",
  IP_CHECK: "off",
  TOKEN_AUTO_REFRESH: "off",
  LOG_LEVEL: "error",
  CG_ENV_FILE: ""
});

const app = createApp(runtime);
await app.listen({ port: 0, host: "127.0.0.1" });
const port = (app.server.address() as AddressInfo).port;

runtime.accounts.create({
  label: "流式号",
  kind: "oauth",
  accessToken: "tok-1",
  refreshToken: "ref-1",
  expiresAt: Math.floor(Date.now() / 1000) + 7200
});
const key = runtime.keys.create({ name: "api-key", fingerprintMode: "passthrough" });

const CC: Record<string, string> = {
  "content-type": "application/json",
  "x-api-key": key.plaintext,
  "user-agent": "claude-cli/2.1.293 (external, cli)",
  "x-app": "cli",
  "anthropic-version": "2023-06-01",
  "x-claude-code-session-id": "sess-api-1"
};

/** 收 SSE，同时记录分几次到达、首字节耗时 */
function sseRequest(body: unknown): Promise<{
  status: number;
  text: string;
  chunks: number;
  firstByteMs: number;
}> {
  return new Promise((resolve, reject) => {
    const payload = Buffer.from(JSON.stringify(body));
    const started = Date.now();
    const req = http.request(
      { hostname: "127.0.0.1", port, path: "/v1/messages", method: "POST",
        headers: { ...CC, "content-length": String(payload.length) }, agent: false },
      (res) => {
        const chunks: Buffer[] = [];
        let firstByteMs = 0;
        let parts = 0;
        res.on("data", (c: Buffer) => {
          if (firstByteMs === 0) firstByteMs = Date.now() - started;
          parts++;
          chunks.push(c);
        });
        res.on("end", () => resolve({
          status: res.statusCode ?? 0,
          text: Buffer.concat(chunks).toString("utf8"),
          chunks: parts,
          firstByteMs
        }));
        res.on("error", reject);
      }
    );
    req.on("error", reject);
    req.end(payload);
  });
}

function plain(
  pathname: string,
  opts: { method?: string; body?: unknown; headers?: Record<string, string> } = {}
): Promise<{ status: number; text: string; location: string }> {
  return new Promise((resolve, reject) => {
    const payload = opts.body === undefined ? null : Buffer.from(JSON.stringify(opts.body));
    const headers: Record<string, string> = { ...(opts.headers ?? {}) };
    if (payload) {
      headers["content-type"] = "application/json";
      headers["content-length"] = String(payload.length);
    }
    const req = http.request(
      { hostname: "127.0.0.1", port, path: pathname, method: opts.method ?? "GET", headers, agent: false },
      (res) => {
        const c: Buffer[] = [];
        res.on("data", (x: Buffer) => c.push(x));
        res.on("end", () => resolve({
          status: res.statusCode ?? 0,
          text: Buffer.concat(c).toString("utf8"),
          location: String(res.headers.location ?? "")
        }));
      }
    );
    req.on("error", reject);
    req.end(payload ?? undefined);
  });
}

/* ================= A. Fastify 真的在路由 ================= */
console.log("\n=== A. 路由归 Fastify ===");
/* /healthz 已删 —— 健康检查改用 Claude Code 契约点名的 /api/hello。
   它必须无鉴权可访问，否则 Docker HEALTHCHECK 就没东西可打。 */
const helloPublic = await plain("/api/hello");
eq("api/hello 200", helloPublic.status, 200);

eq("/healthz 已删除", (await plain("/healthz")).status, 404);

const missing = await plain("/no-such-route");
eq("未知路径 404", missing.status, 404);
ok("404 是 Fastify 回的（不是 core）", missing.text.includes("Route GET:/no-such-route not found"),
  missing.text.slice(0, 120));

const hello = await plain("/api/hello");
eq("api/hello 200", hello.status, 200);

const headHello = await new Promise<number>((resolve, reject) => {
  const req = http.request({ hostname: "127.0.0.1", port, path: "/api/hello", method: "HEAD", agent: false },
    (res) => { res.resume(); resolve(res.statusCode ?? 0); });
  req.on("error", reject); req.end();
});
eq("HEAD /api/hello 200（没被 exposeHeadRoutes 撞掉）", headHello, 200);

/*
 * 控制台是 apps/web 的 Vue 产物，由 @fastify/static 挂在 /panel 下。
 * 产物要先 build 才有 —— 没有就跳过这几条（而不是假装通过）。
 */
const webIndex = path.join(REPO_ROOT, "apps", "web", "dist", "index.html");
if (fs.existsSync(webIndex)) {
  /* /panel 现在只是跳到当前激活模板 —— 模板系统见 /api/templates */
  const panelRedirect = await plain("/panel");
  eq("/panel 302 到激活模板", panelRedirect.status, 302);

  const mount = panelRedirect.location;
  ok("落点是 /panel/t/<id>/ 形态", /\/panel\/t\/[a-z0-9._-]+\/$/.test(mount), mount);

  const shell = await plain(mount.startsWith("/") ? mount : "/panel/t/default/");
  eq("模板外壳 200", shell.status, 200);
  ok("是 Vue 控制台", shell.text.includes("ClaudeGate"), shell.text.slice(0, 120));

  /* 相对资源路径 —— 模板能挂到任意目录靠的就是这个 */
  const rel = (shell.text.match(/src="(\.\/assets\/[A-Za-z0-9_.-]+\.js)"/) ?? [])[1];
  ok("资源是相对路径", !!rel, shell.text.slice(0, 300));
  if (rel) {
    const base = mount.startsWith("/") ? mount : "/panel/t/default/";
    eq("那个资源按相对路径取得到", (await plain(base + rel.replace("./", ""))).status, 200);
  }

  /* 旧面板的东西必须彻底没了 */
  eq("旧面板资源已删除", (await plain("/panel/assets/core.js")).status, 404);
  eq("旧面板 API 已删除", (await plain("/panel/api?action=overview")).status, 404);

  /* 模板管理接口 */
  const tpl = await plain("/api/templates", { headers: { "x-admin-token": "api-test-admin" } });
  eq("模板列表 200", tpl.status, 200);
  ok("列表里有 default", tpl.text.includes('"id":"default"'), tpl.text.slice(0, 200));
} else {
  console.log("  SKIP  控制台产物不存在（先 npm -w @claudegate/web run build），跳过 /panel 断言");
}

/* ================= B. 鉴权 ================= */
console.log("\n=== B. 鉴权 ===");
const noKey = await plain("/v1/messages", { method: "POST", body: { model: "m", messages: [] } });
eq("没带 Key —— 401", noKey.status, 401);

/* ================= C. 非流式 ================= */
console.log("\n=== C. 非流式转发 ===");
const beforeCalls = upstream.calls;
const nonStream = await plain("/v1/messages", {
  method: "POST",
  headers: CC,
  body: { model: "claude-sonnet-4-5-20250929", max_tokens: 16, messages: [{ role: "user", content: "hi" }] }
});
eq("200", nonStream.status, 200);
ok("上游被调用", upstream.calls > beforeCalls);

console.log("\n=== D. 指纹头仍然注进上游 ===");
const lastHeaders = upstream.last?.headers ?? {};
ok("user-agent 是 Claude Code 的", String(lastHeaders["user-agent"] ?? "").includes("claude-cli"),
  "got=" + String(lastHeaders["user-agent"]));
ok("anthropic-version 传过去了", String(lastHeaders["anthropic-version"] ?? "").length > 0,
  "got=" + String(lastHeaders["anthropic-version"]));
/* 客户端用的是网关签的 Key，上游必须换成账号自己的凭据。
   OAuth 号走 Authorization: Bearer，Console 号才走 x-api-key —— 两种都要能认 */
const upAuth = String(lastHeaders["authorization"] ?? "");
const upKey = String(lastHeaders["x-api-key"] ?? "");
ok("客户端的 Key 没有透传到上游", upKey !== key.plaintext && upAuth !== key.plaintext,
  "x-api-key=" + upKey.slice(0, 12) + " authorization=" + upAuth.slice(0, 16));
ok("上游拿到的是这个号的令牌", upAuth === "Bearer tok-1", "got=" + upAuth.slice(0, 24));

/* ================= E. SSE 真流式穿过 Fastify ================= */
console.log("\n=== E. SSE 真流式 ===");
const sse = await sseRequest({
  model: "claude-sonnet-4-5-20250929",
  max_tokens: 32,
  stream: true,
  messages: [{ role: "user", content: "hi" }]
});
eq("200", sse.status, 200);
ok("message_start 到了", sse.text.includes("message_start"), sse.text.slice(0, 120));
ok("message_stop 到了", sse.text.includes("message_stop"));
ok("四个事件一个不漏", (sse.text.match(/^event: /gm) ?? []).length >= 4,
  "got=" + (sse.text.match(/^event: /gm) ?? []).length);
ok("首字节 < 1s（没被 Fastify 攒着）", sse.firstByteMs > 0 && sse.firstByteMs < 1000, "firstByteMs=" + sse.firstByteMs);
ok("分段到达而不是一次性", sse.chunks >= 2, "chunks=" + sse.chunks);

/* ================= F. 关停 ================= */
console.log("\n=== F. 关停 ===");
await app.close();
await runtime.close();
await upstream.close();
try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* 忽略 */ }
ok("能干净关停", true);

clearTimeout(watchdog);
console.log("\n" + (fail === 0 ? "全部通过" : "有失败"));
console.log("PASS " + pass + "   FAIL " + fail);
if (fail) {
  console.log("\n失败明细：");
  for (const f of failures) console.log("  - " + f);
}
process.exit(fail ? 1 : 0);
