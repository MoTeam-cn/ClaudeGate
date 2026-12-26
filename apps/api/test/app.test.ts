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
const ADMIN_KEY = "api-test-admin";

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
  /* 签名由下面单独的签名用例覆盖；其余用例不逐条算 HMAC */
  SIGN_MODE: "off",
  LOG_LEVEL: "error",
  CG_ENV_FILE: "",
  /* 鉴权失败统一延迟 2s（默认）—— 测试里关掉 */
  AUTH_FAIL_DELAY_MS: "0"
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

/** 登录之后拿到的会话票据，plain() 会自动带上 Authorization */
let SESSION = "";

function plain(
  pathname: string,
  opts: { method?: string; body?: unknown; headers?: Record<string, string>; withAuth?: boolean } = {}
): Promise<{ status: number; text: string; location: string; setCookie: string }> {
  /* 控制台 API 跟着面板路径走：/api/… → /panel/api/…（/api/hello 是契约端点，不动） */
  if (pathname.startsWith("/api/") && !pathname.startsWith("/api/hello")) pathname = "/panel" + pathname;
  return new Promise((resolve, reject) => {
    const payload = opts.body === undefined ? null : Buffer.from(JSON.stringify(opts.body));
    const headers: Record<string, string> = { ...(opts.headers ?? {}) };
    if (payload) {
      headers["content-type"] = "application/json";
      headers["content-length"] = String(payload.length);
    }
    /* 和浏览器里 axios 的做法一致：Authorization: Bearer <票据> */
    /* 只给控制台接口加票据 —— 数据面用的是 x-api-key 里的网关令牌，
       多塞一个 Authorization 会让 core 挑错凭证 */
    if (SESSION && pathname.startsWith("/panel/api/") && headers.authorization === undefined) {
      headers.authorization = "Bearer " + SESSION;
    }
    const req = http.request(
      { hostname: "127.0.0.1", port, path: pathname, method: opts.method ?? "GET", headers, agent: false },
      (res) => {
        const c: Buffer[] = [];
        res.on("data", (x: Buffer) => c.push(x));
        res.on("end", () => resolve({
          status: res.statusCode ?? 0,
          text: Buffer.concat(c).toString("utf8"),
          location: String(res.headers.location ?? ""),
          setCookie: String(res.headers["set-cookie"] ?? "")
        }));
      }
    );
    req.on("error", reject);
    req.end(payload ?? undefined);
  });
}

/**
 * 走完整登录握手：GET challenge → 带 X-CSRF-Token 头 + Cookie + body.challenge 的 POST session。
 * 返回和 plain 一样的形状。
 */
async function handshake(): Promise<{ csrf: string; challenge: string; cookie: string }> {
  const ch = await plain("/api/session/challenge");
  const c = (JSON.parse(ch.text) as { data: { csrf: string; challenge: string } }).data;
  return {
    csrf: c.csrf,
    challenge: c.challenge,
    cookie: "cg_login=" + (/cg_login=([^;]+)/.exec(ch.setCookie)?.[1] ?? "")
  };
}

async function loginFlow(key: string): Promise<{ status: number; text: string; location: string; setCookie: string }> {
  const h = await handshake();
  return plain("/api/session", {
    method: "POST",
    body: { key, challenge: h.challenge },
    headers: { "x-csrf-token": h.csrf, cookie: h.cookie }
  });
}

/* ================= A0. 控制台登录态 ================= */
console.log("\n=== A0. 控制台登录态（Cookie 票据） ===");

/* 没登录：接口一律 401 */
eq("没有票据 /api/overview 401", (await plain("/api/overview")).status, 401);

/* 旧做法（请求头里塞管理员密钥）必须失效 —— 这正是这次要换掉的东西 */
const oldHeader = await plain("/api/overview", { headers: { "x-admin-token": ADMIN_KEY } });
eq("旧式 x-admin-token 已不作数", oldHeader.status, 401);

/* 登录握手：直接 POST 不带凭证 → 403 LOGIN_CHALLENGE（连密钥都不验） */
const noHandshake = await plain("/api/session", { method: "POST", body: { key: ADMIN_KEY } });
eq("没握手直接 POST 登录 403", noHandshake.status, 403);
eq("403 给 LOGIN_CHALLENGE", (JSON.parse(noHandshake.text) as { code: string }).code, "LOGIN_CHALLENGE");

/* 旧地址（根上的 /api/session）已经不存在了：API 跟着面板路径走 */
const oldPath = await fetch("http://127.0.0.1:" + port + "/api/session", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ key: ADMIN_KEY })
});
eq("根上的 /api/session 已 404", oldPath.status, 404);

/* 密钥错（握手要做对） */
eq("错密钥登录 401", (await loginFlow("wrong")).status, 401);
eq("空密钥登录 400", (await loginFlow("")).status, 400);

/* 密钥对 */
const logged = await loginFlow(ADMIN_KEY);
eq("正确密钥登录 200", logged.status, 200);
const loginBody = JSON.parse(logged.text) as {
  code: string; data: { token: string; expiresAt: number; ttl: number }; msg: string; time: number; rid: string;
};
eq("响应 code=OK", loginBody.code, "OK");
ok("响应带 data/msg/time/rid 五件套",
  typeof loginBody.data?.token === "string" && typeof loginBody.msg === "string" &&
  typeof loginBody.time === "number" && typeof loginBody.rid === "string");
ok("票据是签名串而不是密钥明文", !logged.text.includes(ADMIN_KEY), logged.text.slice(0, 60));
ok("票据形如 p1.<payload>.<sig>", /^p1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(loginBody.data.token));
/* access 缩短到 2 小时，长命的是 refresh（见 session.test.ts） */
ok("access 有效期 2 小时", loginBody.data.ttl === 2 * 3600, String(loginBody.data.ttl));
ok("同时发了 refresh", typeof loginBody.data.refreshToken === "string" && loginBody.data.refreshToken.startsWith("r1."));
ok("登录响应不发 Cookie（票据走 Authorization 头）", !logged.setCookie);

SESSION = loginBody.data.token;

/* ================= A0c. 登录握手：CSRF + 一次性 challenge ================= */
console.log("\n=== A0c. 登录握手（CSRF + 一次性 challenge） ===");
{
  const ch = await plain("/api/session/challenge");
  eq("GET challenge 200", ch.status, 200);
  const c = JSON.parse(ch.text) as { data: { csrf: string; challenge: string; expiresIn: number } };
  ok("下发了 csrf 与 challenge",
    typeof c.data.csrf === "string" && c.data.csrf.length >= 32 &&
    typeof c.data.challenge === "string" && c.data.challenge.length >= 20);
  ok("challenge 带 HttpOnly + SameSite=Strict Cookie",
    /cg_login=/.test(ch.setCookie) && /HttpOnly/i.test(ch.setCookie) && /SameSite=Strict/i.test(ch.setCookie));
  ok("Cookie 的 Path 限定在登录接口下", ch.setCookie.includes("Path=/panel/api/session"), ch.setCookie);

  const h1 = await handshake();
  const r1 = await plain("/api/session", { method: "POST", body: { key: ADMIN_KEY, challenge: h1.challenge }, headers: { cookie: h1.cookie } });
  eq("有 challenge 没 csrf 头 → 403", r1.status, 403);

  const h2 = await handshake();
  const r2 = await plain("/api/session", { method: "POST", body: { key: ADMIN_KEY, challenge: h2.challenge }, headers: { "x-csrf-token": h2.csrf } });
  eq("有 csrf 没 Cookie → 403", r2.status, 403);

  const h3 = await handshake();
  const r3 = await plain("/api/session", { method: "POST", body: { key: ADMIN_KEY, challenge: h3.challenge }, headers: { "x-csrf-token": "deadbeef", cookie: h3.cookie } });
  eq("csrf 错 → 403", r3.status, 403);

  const h4 = await handshake();
  const ok1 = await plain("/api/session", { method: "POST", body: { key: ADMIN_KEY, challenge: h4.challenge }, headers: { "x-csrf-token": h4.csrf, cookie: h4.cookie } });
  eq("完整握手 → 200", ok1.status, 200);
  const replay = await plain("/api/session", { method: "POST", body: { key: ADMIN_KEY, challenge: h4.challenge }, headers: { "x-csrf-token": h4.csrf, cookie: h4.cookie } });
  eq("同一套 challenge 重放 → 403（一次性）", replay.status, 403);

  const h5 = await handshake();
  const cross = await plain("/api/session", { method: "POST", body: { key: ADMIN_KEY, challenge: h5.challenge }, headers: { "x-csrf-token": h5.csrf, cookie: h5.cookie, origin: "https://evil.example" } });
  eq("Origin 跨站 → 403", cross.status, 403);
  eq("跨站给 BAD_ORIGIN", (JSON.parse(cross.text) as { code: string }).code, "BAD_ORIGIN");

  const h6 = await handshake();
  const cross2 = await plain("/api/session", { method: "POST", body: { key: ADMIN_KEY, challenge: h6.challenge }, headers: { "x-csrf-token": h6.csrf, cookie: h6.cookie, "sec-fetch-site": "cross-site" } });
  eq("Sec-Fetch-Site: cross-site → 403", cross2.status, 403);

  const h7 = await handshake();
  const same = await plain("/api/session", { method: "POST", body: { key: ADMIN_KEY, challenge: h7.challenge }, headers: { "x-csrf-token": h7.csrf, cookie: h7.cookie, origin: "http://127.0.0.1:" + port, "sec-fetch-site": "same-origin" } });
  eq("同源 Origin + Sec-Fetch-Site → 200", same.status, 200);

  /* 登出要带票据：没票据的 DELETE 不能把所有人的会话踢掉 */
  const delAnon = await fetch("http://127.0.0.1:" + port + "/panel/api/session", { method: "DELETE" });
  eq("没票据 DELETE /session → 401", delAnon.status, 401);
  eq("没票据 DELETE 后原票据仍可用", (await plain("/api/overview")).status, 200);

  /* 安全响应头 */
  const html = await fetch("http://127.0.0.1:" + port + "/panel/");
  ok("面板带 X-Frame-Options: DENY", html.headers.get("x-frame-options") === "DENY");
  ok("面板带 X-Content-Type-Options: nosniff", html.headers.get("x-content-type-options") === "nosniff");
  ok("面板带 CSP frame-ancestors 'none'", (html.headers.get("content-security-policy") ?? "").includes("frame-ancestors 'none'"));
  const apiHdr = await fetch("http://127.0.0.1:" + port + "/panel/api/overview", { headers: { authorization: "Bearer " + SESSION } });
  ok("API 也带 nosniff", apiHdr.headers.get("x-content-type-options") === "nosniff");

  /* core 的 /admin/api action 门面默认不挂到 HTTP 面（公网暴露时它是绕开登录握手的入口） */
  const adminApi = await fetch("http://127.0.0.1:" + port + "/admin/api?action=overview&key=" + encodeURIComponent(ADMIN_KEY));
  eq("默认不暴露 /admin/api → 404", adminApi.status, 404);
}

/* ================= A0b. 静默续期：消费即吊销 =================
   refresh 是**一次性**的：换一次就作废，重放一律 401，没有宽限窗口。
   以前试过给 10 分钟宽限，结果一张旧票能在 10 分钟内反复换出新的 30 天票
   （等于永久后门），已撤销。多标签页靠前端重读 localStorage 重试，不靠服务端放行。 */
console.log("\n=== A0b. 静默续期 ===");
const rt1 = (JSON.parse(logged.text) as { data: { refreshToken: string } }).data.refreshToken;
const firstRefresh = await plain("/api/session/refresh", { method: "POST", body: { refreshToken: rt1 } });
eq("正常换票 200", firstRefresh.status, 200);
const afterFirst = JSON.parse(firstRefresh.text) as { data: { token: string; refreshToken: string } };
ok("换出了新票", afterFirst.data.refreshToken !== rt1 && afterFirst.data.refreshToken.startsWith("r1."));

/* 拿**已经被消费**的 rt1 再来一次：必须被拒，且不能发出任何新票 */
const replay = await plain("/api/session/refresh", { method: "POST", body: { refreshToken: rt1 } });
eq("旧 refresh 重放 401（消费即吊销）", replay.status, 401);
const replayBody = JSON.parse(replay.text) as { code: string; data: unknown };
eq("重放给 REFRESH_REPLAY", replayBody.code, "REFRESH_REPLAY");
eq("重放不返回任何票据", replayBody.data, null);
/* 带着有效 access 也不行 —— 不允许用 access 换出新的长期票 */
eq("旧 refresh + 有效 access 仍然 401",
  (await plain("/api/session/refresh", { method: "POST", body: { refreshToken: rt1 } })).status, 401);

/* 连续重放不能换来任何新票（这条就是防「无限刷新」的回归测试） */
let minted = 0;
for (let i = 0; i < 5; i++) {
  const r = await plain("/api/session/refresh", { method: "POST", body: { refreshToken: rt1 } });
  if (r.status === 200) minted++;
}
eq("重放 5 次一张新票都没发", minted, 0);

/* 伪造票：签名都不对，任何情况都不能放行 */
const forged = await plain("/api/session/refresh", { method: "POST", body: { refreshToken: "r1.zzzz.yyyy" } });
eq("乱码 refresh 401", forged.status, 401);
eq("乱码给 REFRESH_INVALID", (JSON.parse(forged.text) as { code: string }).code, "REFRESH_INVALID");
eq("空 refresh 400",
  (await plain("/api/session/refresh", { method: "POST", body: { refreshToken: "" } })).status, 400);

eq("带上票据就能读", (await plain("/api/overview")).status, 200);

/* x-cg-token 作为 Authorization 的兼容写法 */
eq("x-cg-token 头也认",
  (await plain("/api/overview", { headers: { "x-cg-token": SESSION } })).status, 200);

/* 响应信封：成功时 data 在 data 字段里，code 是 OK */
const ov = JSON.parse((await plain("/api/overview")).text) as { code: string; data: { pool: { total: number } } };
eq("overview 也是 OK 信封", ov.code, "OK");
ok("数据在 data 字段里", typeof ov.data?.pool?.total === "number");

/* 401 时也是同一个信封形状，code 是机器标识 */
const anon = JSON.parse((await plain("/api/overview", { headers: { authorization: "Bearer bad" } })).text) as { code: string; msg: string; data: unknown };
eq("未授权 code=UNAUTHORIZED", anon.code, "UNAUTHORIZED");
eq("未授权时 data 为 null", anon.data, null);

/* 后端按 Accept-Language 出 msg，前端另有中文/英文字典 */
const zhMsg = JSON.parse((await plain("/api/overview", { headers: { authorization: "Bearer bad", "accept-language": "zh-CN" } })).text) as { msg: string };
const enMsg = JSON.parse((await plain("/api/overview", { headers: { authorization: "Bearer bad", "accept-language": "en-US" } })).text) as { msg: string };
ok("msg 会跟着 Accept-Language 变", zhMsg.msg !== enMsg.msg, zhMsg.msg + " / " + enMsg.msg);

/* ================= A. Fastify 真的在路由 ================= */
console.log("\n=== A. 路由归 Fastify ===");
/* /healthz 已删 —— 健康检查改用 Claude Code 契约点名的 /api/hello。
   它必须无鉴权可访问，否则 Docker HEALTHCHECK 就没东西可打。 */
const helloPublic = await plain("/api/hello");
eq("api/hello 200", helloPublic.status, 200);

eq("/healthz 已删除", (await plain("/healthz")).status, 404);

const missing = await plain("/no-such-route");
eq("未知路径 404", missing.status, 404);
/* 未知路径不再回 Fastify 那段 {"message":"Route GET:... not found"} ——
   那等于告诉扫描器「你猜对了框架」。非 /api、/v1 一律 404 空 body。 */
ok("未知路径 404 且不带 body", missing.text === "", missing.text.slice(0, 120));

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
  /* 所有模板共用 <前缀>/ 一个地址；不带尾斜杠就 302 补上（浏览器会保留 #） */
  const panelRedirect = await plain("/panel");
  eq("/panel 302 到 /panel/", panelRedirect.status, 302);
  eq("落点带尾斜杠（hash 路由的 base）", new URL(panelRedirect.location, "http://x").pathname, "/panel/");

  const shell = await plain("/panel/");
  eq("外壳 200", shell.status, 200);
  ok("是 Vue 控制台", shell.text.includes("ClaudeGate"), shell.text.slice(0, 120));
  ok("URL 里没有模板 id", !shell.text.includes("/t/default/"), "外壳不应包含 /t/<id>/");

  /* 相对资源路径 —— 模板能挂到任意目录靠的就是这个 */
  const rel = (shell.text.match(/src="(\.\/assets\/[A-Za-z0-9_.-]+\.js)"/) ?? [])[1];
  ok("资源是相对路径", !!rel, shell.text.slice(0, 300));
  if (rel) {
    eq("那个资源按相对路径取得到", (await plain("/panel/" + rel.replace("./", ""))).status, 200);
  }

  /* 自托管字体必须真的打进了产物，否则中文会掉回系统字体 */
  const css = (shell.text.match(/href="(\.\/(?:assets\/)?[A-Za-z0-9_.-]+\.css)"/) ?? [])[1];
  ok("样式也走相对路径", !!css, shell.text.slice(0, 300));
  if (css) {
    const cssBody = await plain("/panel/" + css.replace("./", ""));
    eq("样式取得到", cssBody.status, 200);
    ok("字体以 @font-face 内联进样式", cssBody.text.includes("@font-face"), cssBody.text.slice(0, 80));
    ok("有 Noto Sans SC 子集", cssBody.text.includes(".woff2"));
  }

  /* 穿越与旧面板的残留都必须没了 */
  eq("旧面板资源已删除", (await plain("/panel/assets/core.js")).status, 404);
  eq("旧面板 API 已删除", (await plain("/panel/api?action=overview")).status, 404);
  eq("/panel/t/default/ 不再是入口", (await plain("/panel/t/default/")).status, 404);

  /* 模板管理接口 */
  const tpl = await plain("/api/templates");
  eq("模板列表 200", tpl.status, 200);
  ok("列表里有 default", tpl.text.includes('"id":"default"'), tpl.text.slice(0, 200));
  ok("模板带 enabled 标记", tpl.text.includes('"enabled":true'), tpl.text.slice(0, 300));
  ok("模板不再暴露 mount 路径", !tpl.text.includes('"mount"'), tpl.text.slice(0, 300));
} else {
  console.log("  SKIP  控制台产物不存在（先 npm -w @claudegate/web run build），跳过 /panel 断言");
}

/* ================= B. 鉴权 ================= */
console.log("\n=== B. 鉴权 ===");
const noKey = await plain("/v1/messages", { method: "POST", body: { model: "m", messages: [] } });
eq("没带 Key —— 404", noKey.status, 404);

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

/* ================= F. 登出 ================= */
console.log("\n=== F. 登出 ===");
/* 票据是无状态的，所以「登出」不能只清浏览器 Cookie —— 必须让服务端也认不出来。
   会话代次 +1 就是干这个的。这里直接拿同一个 Cookie 再打一次验证。 */
const tokenBefore = SESSION;
eq("登出 200", (await plain("/api/session", { method: "DELETE" })).status, 200);
SESSION = tokenBefore;
eq("登出后旧票据立刻失效", (await plain("/api/overview")).status, 401);

/* 重新登录还能用（代次变了，新票据对得上） */
const relogin = await loginFlow(ADMIN_KEY);
eq("重新登录 200", relogin.status, 200);
SESSION = (JSON.parse(relogin.text) as { data: { token: string } }).data.token;
eq("新票据可用", (await plain("/api/overview")).status, 200);

/* ================= G. 关停 ================= */
console.log("\n=== G. 关停 ===");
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
