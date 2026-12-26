#!/usr/bin/env node
/**
 * 演示面板。
 *
 * 只为了看界面：塞一批假账号、假 Key、假日志，然后照常起服务。
 * **不连上游**（IP_CHECK=off、不配代理），发出去的请求一律 401/找不到号，
 * 所以这个入口只适合本地看效果，不要挂到公网。
 *
 * 运行：npm run demo
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createRuntime } from "@claudegate/core/src/server.ts";
import type { UsageSnapshot } from "@claudegate/core/src/types.ts";

import { createApp } from "../src/app.ts";

const REPO = fileURLToPath(new URL("../../../", import.meta.url));
const DATA_DIR = process.env.DEMO_DATA_DIR ?? path.join(REPO, ".demo-data");
const PORT = Number(process.env.PORT ?? 8088);
const ADMIN = process.env.ADMIN_TOKEN ?? "demo-panel-key";

/* 先把 process.env 铺开 —— 这样 PANEL_PATH / PANEL_ROOT_REDIRECT 之类的
   环境变量也能直接试，不用改脚本；下面几项是演示场景的固定值，覆盖掉同名环境变量。 */
const runtime = createRuntime({
  ...process.env,
  PORT: String(PORT),
  HOST: process.env.HOST ?? "127.0.0.1",
  DATA_DIR,
  ADMIN_TOKEN: ADMIN,
  SECRET: "demo-secret-not-for-production-use",
  IP_CHECK: "off",
  TOKEN_AUTO_REFRESH: "off",
  LOG_LEVEL: "warn",
  PUBLIC_URL: "http://127.0.0.1:" + PORT,
  CG_ENV_FILE: ""
});

const { accounts, keys, logs, settings } = runtime.ctx;

function usage(windows: Record<string, [number, number | null]>, sub = "max_5x"): UsageSnapshot {
  const out: Record<string, { utilization: number | null; resetsAt: number | null; status?: string }> = {};
  const now = Math.floor(Date.now() / 1000);
  for (const k of Object.keys(windows)) {
    const [util, resetInSec] = windows[k];
    out[k] = { utilization: util, resetsAt: resetInSec === null ? null : now + resetInSec, status: util >= 0.95 ? "rejected" : "allowed" };
  }
  return { ok: true, source: "oauth", subscriptionType: sub, windows: out, fetchedAt: Date.now() };
}

function seed(): void {
  if (accounts.list().length) {
    console.log("已有数据，跳过播种（想重来就删掉 " + DATA_DIR + "）");
    return;
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const now = Date.now();

  /* ---------- 号码 ---------- */
  const a1 = accounts.create({ label: "主力号 · 长期", kind: "oauth", accessToken: "demo-a1", refreshToken: "demo-r1", expiresAt: nowSec + 7200, scope: "user:inference user:profile" });
  accounts.update(a1.id, { email: "main@example.com" });
  accounts.saveUsage(a1.id, usage({ five_hour: [0.62, 3 * 3600], seven_day: [0.31, 4 * 86400] }, "max_20x"));
  for (let i = 0; i < 128; i++) accounts.bumpRequest(a1.id);


  /* ---------- 额度采样（演示「1% 额度值多少钱」）----------
     折算必须有两次快照相减，所以这里造两个历史点：
     a1 的 5h 窗口从 50% 涨到 62%，期间那些请求的成本就是 Δusd。
     注意：ts 用毫秒 —— 要和 request_logs.ts 一致。 */
  try {
    const fiveReset = (accounts.list().find((x) => x.id === a1.id)?.usage?.windows?.five_hour?.resetsAt ?? null) as number | null;
    if (fiveReset) {
      const ins = runtime.ctx.db.raw.prepare(
        "INSERT INTO usage_samples (account_id, ts, window, utilization, resets_at) VALUES (?,?,?,?,?)"
      );
      ins.run(a1.id, now - 50 * 60_000, "five_hour", 0.5, fiveReset);
      ins.run(a1.id, now - 5 * 60_000, "five_hour", 0.62, fiveReset);
      /* 再放一段跨过窗口重置的：它必须被折算逻辑丢弃 */
      ins.run(a1.id, now - 6 * 3_600_000, "five_hour", 0.2, fiveReset - 3600);
      ins.run(a1.id, now - 5 * 3_600_000, "five_hour", 0.45, fiveReset);
    }
  } catch (err) {
    console.warn("演示采样写入失败：", err instanceof Error ? err.message : err);
  }

  const a2 = accounts.create({ label: "备用号", kind: "oauth", accessToken: "demo-a2", refreshToken: "demo-r2", expiresAt: nowSec + 5400, scope: "user:inference" });
  accounts.update(a2.id, { email: "backup@example.com" });
  accounts.saveUsage(a2.id, usage({ five_hour: [0.12, 4 * 3600], seven_day: [0.08, 6 * 86400] }, "pro"));
  for (let i = 0; i < 34; i++) accounts.bumpRequest(a2.id);

  const a3 = accounts.create({ label: "Console · 生产", kind: "apikey", apiKey: "sk-ant-api03-DEMO-aaaaaaaaaaaaaaaaaaaaaaaa" });
  accounts.saveUsage(a3.id, usage({ input_tokens: [0.44, 60], output_tokens: [0.71, 60] }, "console"));
  for (let i = 0; i < 402; i++) accounts.bumpRequest(a3.id);

  const a4 = accounts.create({ label: "旧号（429 冷却中）", kind: "oauth", accessToken: "demo-a4", refreshToken: "demo-r4", expiresAt: nowSec + 3600 });
  accounts.update(a4.id, { email: "old@example.com" });
  accounts.saveUsage(a4.id, usage({ five_hour: [0.97, 40 * 60], seven_day: [0.55, 5 * 86400] }, "ultra"));
  accounts.markError(a4.id, "429 rate_limit_error: 5 小时窗口已满", 9 * 60 * 1000);

  const a5 = accounts.create({ label: "订阅已到期", kind: "oauth", accessToken: "demo-a5", refreshToken: "demo-r5", expiresAt: nowSec + 1800 });
  accounts.update(a5.id, { email: "expired@example.com" });
  accounts.saveUsage(a5.id, usage({ five_hour: [1, 3600], seven_day: [1, 3 * 86400] }, "team"));
  accounts.markExhausted(a5.id, "5 小时窗口用量已打满", nowSec + 3300);

  const a6 = accounts.create({ label: "Console · 已停用", kind: "apikey", apiKey: "sk-ant-api03-DEMO-bbbbbbbbbbbbbbbbbbbbbbbb" });
  accounts.update(a6.id, { status: "disabled" });
  for (let i = 0; i < 12; i++) accounts.bumpRequest(a6.id);

  const a7 = accounts.create({ label: "异常号（401）", kind: "oauth", accessToken: "demo-a7", refreshToken: "demo-r7", expiresAt: nowSec - 600 });
  accounts.update(a7.id, { email: "broken@example.com" });
  accounts.setStatus(a7.id, "error", "401 invalid x-api-key：这个号的 Key 被上游吊销了");

  /* ---------- Key ---------- */
  /* create 返回 { record, plaintext } —— 之前直接当 record 用，name/id 全是 undefined，
     面板上的「API Key」列因此一直空着 */
  const k1 = keys.create({ name: "Claude Code", fingerprintMode: "claude_code", quotaEnabled: true, rateLimitPerMin: 60, dailyRequestLimit: 2000, dailyTokenLimit: 40_000_000 }).record;
  const k2 = keys.create({ name: "脚本 · 批量任务", fingerprintMode: "passthrough", quotaEnabled: true, dailyRequestLimit: 500 }).record;
  const k3 = keys.create({ name: "已停用", fingerprintMode: "claude_code" }).record;
  keys.update(k3.id, { enabled: false });

  void k1; void k2;

  /* ---------- 请求日志 ---------- */
  const models = ["claude-opus-5-5", "claude-sonnet-4-5-20250929", "claude-haiku-4-5-20251001", "deepseek-v4.1-flash"];
  const outcomes: Array<"ok" | "ok" | "ok" | "ok" | "blocked" | "error"> = ["ok", "ok", "ok", "ok", "blocked", "error"];
  const paths = ["/v1/messages", "/v1/messages", "/v1/messages", "/v1/messages/count_tokens", "/v1/chat/completions"];

  for (let i = 0; i < 60; i++) {
    const outcome = outcomes[i % outcomes.length];
    const model = models[i % models.length];
    const stream = i % 3 !== 0;
    const ts = now - i * 97_000;
    logs.writeRequest({
      id: "demo-req-" + i,
      ts,
      clientIp: "192.168.1." + (10 + (i % 20)),
      apiKeyId: i % 5 === 0 ? k2.id : k1.id,
      apiKeyName: i % 5 === 0 ? k2.name : k1.name,
      protocol: model.startsWith("deepseek") ? "openai" : "anthropic",
      method: "POST",
      path: paths[i % paths.length] ?? "/v1/messages",
      model,
      upstreamModel: model,
      accountId: outcome === "ok" ? a1.id : null,
      accountLabel: outcome === "ok" ? a1.label : null,
      status: outcome === "ok" ? 200 : outcome === "blocked" ? 400 : 529,
      outcome,
      blockReason: outcome === "blocked" ? "stego_marker_detected" : null,
      blockDetail: outcome === "blocked" ? "输出里带了已知的隐写码位" : null,
      durationMs: 420 + ((i * 37) % 2600),
      stream,
      promptTokens: 800 + ((i * 613) % 9000),
      completionTokens: stream ? 120 + ((i * 97) % 900) : 0,
      cacheCreationTokens: stream ? 240 : 0,
      cacheReadTokens: stream ? 1500 : 0,
      errorMessage: outcome === "error" ? "upstream 529 overloaded_error" : null,
      userAgent: "claude-cli/2.1.293 (external, cli)"
    });
  }

  /* ---------- 内存桶样本（概览曲线与链路拓扑的演示数据） ---------- */
  const acctPool = [a1, a4, a6].map((a) => a.label);
  /* 铺到最近 55 分钟里：只塞「现在」的话曲线只有一个点，看着像没数据 */
  for (let i = 0; i < 180; i++) {
    const ok = i % 7 !== 0;
    /* 每分钟最多一个点：同一分钟塞三个点会让 x 轴出现重复标签 */
    const back = Math.floor(i / 3) * 60_000;
    runtime.ctx.metrics.record({
      at: now - back,
      key: i % 6 === 0 ? k2.name : k1.name,
      account: acctPool[i % acctPool.length]!,
      model: models[i % models.length]!,
      status: ok ? 200 : 529,
      tokensIn: 800 + ((i * 131) % 5200),
      tokensOut: 120 + ((i * 57) % 900),
      ms: 380 + ((i * 43) % 2400),
      chain: ["guard", "stego", i % 3 === 0 ? "reqid" : "", i % 2 === 0 ? "stream" : ""].filter(Boolean)
    });
  }

  /*
   * 本地拦截的请求：有 key、没出网 —— 链路图里应显示为「本地拦截」而不是一条流向上游的线。
   * （鉴权失败/被认证风控拦下的请求现在不进链路图了，只在「认证风控」卡片里看。）
   */
  for (let i = 0; i < 4; i++) {
    runtime.ctx.metrics.record({
      at: now - (i + 1) * 90_000,
      key: k2.name,
      account: "未分配",
      model: models[i % models.length]!,
      status: 403,
      ms: 3,
      forwarded: false,
      chain: ["guard"]
    });
  }

  /* 认证风控演示：一个 IP 在窗口内失败 10 次 → 之后该 IP 的失败请求被限速 15 分钟（默认阈值） */
  const attacker = "203.0.113.7";
  for (let i = 0; i < 10; i++) {
    logs.writeRequest({
      id: "demo-unauth-" + i,
      ts: now - (10 - i) * 20_000,
      clientIp: attacker,
      apiKeyId: null,
      apiKeyName: null,
      protocol: "anthropic",
      method: "POST",
      path: "/v1/messages",
      model: null,
      upstreamModel: null,
      accountId: null,
      accountLabel: null,
      status: 401,
      outcome: "error",
      blockReason: null,
      blockDetail: null,
      durationMs: 2,
      stream: false,
      promptTokens: 0,
      completionTokens: 0,
      cacheCreationTokens: 0,
      cacheReadTokens: 0,
      errorMessage: "invalid api key",
      userAgent: "curl/8.5.0"
    });
    runtime.ctx.authGuard.fail(attacker);
  }

  /* ---------- 运行日志 ---------- */
  const boot = now - 3 * 3600_000;
  const rt: Array<[string, string, string]> = [
    ["info", "app", "claude-gateway listening on 127.0.0.1:8088"],
    ["info", "app", "guard=strict injectMissing=false transport=https upstream=https://api.anthropic.com"],
    ["info", "pool", "scheduler warmed up, 6 accounts"],
    ["info", "token", "token auto refresh every 60s, lead 600s"],
    ["info", "token", "refreshed 2 of 6 accounts"],
    ["warn", "pool", "account 旧号（429 冷却中） cooling down, 9m left"],
    ["info", "models", "catalog refreshed from builtin, 22 entries"],
    ["error", "upstream", "upstream 529 overloaded_error on claude-opus-5-5"],
    ["info", "quota", "api key 脚本 · 批量任务 used 12/500 today"],
    ["warn", "security", "stego marker detected in output, request blocked"],
    ["info", "pool", "account 订阅已到期 exhausted until 5h window resets"],
    ["info", "app", "control panel login ok from 192.168.1.11"]
  ];
  for (let i = 0; i < rt.length; i++) {
    const r = rt[i];
    if (!r) continue;
    logs.runtime(r[0], r[1], r[2]);
    void boot;
  }

  settings.setMany({ guardMode: "strict", stegoMode: "block", reqIdInResponse: "error", logRetentionDays: 14, runtimeLogMax: 20000 });
  logs.flush();

  const snap = runtime.ctx.metrics.snapshot();
  console.log("已播种：" + accounts.list().length + " 个账号、" + keys.list().length + " 个 Key、60 条请求日志；metrics: " + snap.minute.length + " 分桶 / " + snap.traces.length + " 条链路");
}

seed();

const app = createApp(runtime);

try {
  await app.listen({ port: PORT, host: process.env.HOST ?? "127.0.0.1" });
} catch (e) {
  console.error("起不来（端口被占？换个 PORT）：" + (e instanceof Error ? e.message : String(e)));
  process.exit(1);
}

const panel = runtime.cfg.panelPath;
const line = "=".repeat(66);
console.log([
  "",
  line,
  "  演示面板已启动（只有假数据，不连上游）",
  "",
  "    地址： http://127.0.0.1:" + PORT + panel,
  "    密钥： " + ADMIN,
  "",
  "  数据目录： " + DATA_DIR + "（想重来就删掉它）",
  line,
  ""
].join(String.fromCharCode(10)));

/* 让脚本保持前台运行，Ctrl+C 退出 */
process.on("SIGINT", () => {
  void app.close().then(() => runtime.close()).then(() => process.exit(0));
});
  /* ---------- 会话粘性（演示「调度板」）----------
     直接走一次真实调度：这样面板上的会话、它认准的号、钉住关系都是真的。 */
  try {
    const sessions = ["demo-session-a1b2c3d4", "demo-session-9f8e7d6c", "demo-session-55aa44bb"];
    for (const sid of sessions) {
      const key = createHash("sha256").update(sid).digest("hex").slice(0, 32);
      runtime.ctx.scheduler.pick({ sessionKey: key, sessionLabel: "会话 " + sid.slice(13, 21), sessionSource: "session" });
    }
    /* 一个用 API Key 兜底的会话（没有 session header 的老客户端） */
    const key2 = createHash("sha256").update("api-key-fallback").digest("hex").slice(0, 32);
    runtime.ctx.scheduler.pick({ sessionKey: key2, sessionLabel: "Claude Code", sessionSource: "key" });
    /* 钉一个：面板上直接能看到「已钉住」的样子 */
    const pinnedKey = createHash("sha256").update("demo-session-55aa44bb").digest("hex").slice(0, 32);
    const backup = runtime.ctx.accounts.list().find((x) => x.label.startsWith("备用号"));
    if (backup) runtime.ctx.scheduler.pin(pinnedKey, backup.id, "会话 55aa44bb");
  } catch (err) {
    console.warn("演示粘性写入失败：", err instanceof Error ? err.message : err);
  }


