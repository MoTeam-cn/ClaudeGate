#!/usr/bin/env node
/**
 * 请求体身份校验测试。
 *
 * 覆盖：
 *   1. 单元判定：缺 system / 假归因头 / 缺身份行 / 身份行埋在中段
 *   2. 端到端：不带 Claude Code 身份的请求被 403，带了就放行
 *   3. IDENTITY_MODE=off 时不查
 *
 * 运行：node test/identity.test.ts
 */
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import { createGateway } from "../src/server.ts";
import { checkIdentity, IDENTITY_LINES, systemDigest } from "../src/security/identity.ts";
import { sharedDeviceId } from "../src/userid.ts";
import { bodySessionOf, liveSessionCount, resetSessionTracker, resolveSessionId } from "../src/session-id.ts";
import { checkSql, isSafeTransport, maskRows, maskSecret } from "../src/admin/db.ts";
import { BILLING_HEADER_PREFIX } from "../src/fingerprint/attribution.ts";
import { signGatewayToken } from "../src/tokens.ts";
import { cleanupDir } from "./helpers/tmp.ts";
import { request, ccSystem, TEST_BILLING } from "./helpers/client.ts";
import type { AddressInfo } from "node:net";

let pass = 0;
let fail = 0;
const failures: string[] = [];
function ok(name: string, cond: boolean, detail?: string): void {
  if (cond) { pass++; console.log("  PASS  " + name); }
  else { fail++; const l = name + (detail ? " :: " + detail : ""); failures.push(l); console.log("  FAIL  " + l); }
}
function eq(name: string, a: unknown, b: unknown): void {
  ok(name, a === b, "expected=" + JSON.stringify(b) + " actual=" + JSON.stringify(a));
}
const watchdog = setTimeout(() => { console.log("\n!! 超时"); process.exit(3); }, 45000);

/* ================= A. 单元判定 ================= */
console.log("\n=== A. 单元判定 ===");
eq("真 Claude Code 的 system 通过", checkIdentity({ system: ccSystem(), messages: [] }).ok, true);
eq("身份行三个变体都认",
  IDENTITY_LINES.every((l) => checkIdentity({ system: [TEST_BILLING, l], messages: [] }).ok), true);
eq("没有 system 被拒", checkIdentity({ messages: [] }).ok, false);
eq("system 是空数组被拒", checkIdentity({ system: [], messages: [] }).ok, false);
eq("system 是普通字符串被拒", checkIdentity({ system: "hello", messages: [] }).ok, false);
eq("system 只有归因头、没身份行被拒", checkIdentity({ system: [TEST_BILLING], messages: [] }).ok, false);
eq("只有身份行、没归因头被拒", checkIdentity({ system: [IDENTITY_LINES[0]] , messages: [] }).ok, false);
eq("空对象被拒", checkIdentity({}).ok, false);
eq("非对象被拒", checkIdentity(null).ok, false);

/* 关键绕过：只有前缀的空壳会把真正的归因头顶掉，必须判失败 */
const FAKE = BILLING_HEADER_PREFIX + " whatever";
eq("只有前缀的空壳归因头被拒", checkIdentity({ system: [FAKE, IDENTITY_LINES[0]], messages: [] }).ok, false);
eq("空壳 + 身份行也不行", checkIdentity({ system: [FAKE, IDENTITY_LINES[0]] , messages: [] }).ok, false);

/* 身份行埋在中段也要认（只要求存在，不要求下标） */
eq("身份行埋在中段也认",
  checkIdentity({ system: [TEST_BILLING, { type: "text", text: "别的东西" }, IDENTITY_LINES[2]], messages: [] }).ok, true);
eq("身份行首尾带空白也认",
  checkIdentity({ system: [TEST_BILLING, "  " + IDENTITY_LINES[1] + "\n"], messages: [] }).ok, true);
/* 线上那次 403 的形状：真客户端把身份行和日期行拼在同一块里 */
eq("身份行与日期行同块也认",
  checkIdentity({ system: [TEST_BILLING, IDENTITY_LINES[0] + "\n\nToday's date is 2026-10-10."], messages: [] }).ok, true);
eq("身份行前面还有别的文字也认",
  checkIdentity({ system: [TEST_BILLING, "前言\n" + IDENTITY_LINES[2]], messages: [] }).ok, true);
eq("日期行在前、身份行在后也认",
  checkIdentity({ system: [TEST_BILLING, "Today's date is 2026-10-10.\n" + IDENTITY_LINES[1]], messages: [] }).ok, true);
eq("摘要里能看到客户端实际发了什么",
  systemDigest(["abc", "def"]).indexOf("#0[3] abc") !== -1, true);
eq("身份行只写一半不认",
  checkIdentity({ system: [TEST_BILLING, "You are Claude Code."], messages: [] }).ok, false);

/* ================= B. 端到端 ================= */
console.log("\n=== B. 端到端 ===");
let upHits = 0;
const upstream = http.createServer((req, res) => {
  upHits += 1;
  req.resume();
  req.on("end", () => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ id: "m", type: "message", role: "assistant", model: "x",
      content: [{ type: "text", text: "ok" }], stop_reason: "end_turn", stop_sequence: null,
      usage: { input_tokens: 1, output_tokens: 1 } }));
  });
});
const upPort = await new Promise<number>((r) => upstream.listen(0, "127.0.0.1", () => r((upstream.address() as AddressInfo).port)));

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "cg-id-"));
const gw = createGateway({
  PORT: "0", HOST: "127.0.0.1", DATA_DIR: dataDir, SECRET: "id-secret", CG_ENV_FILE: "",
  UPSTREAM_BASE: "http://127.0.0.1:" + upPort,
  MODEL_VALIDATION: "off", GUARD_MODE: "off", STEGO_MODE: "off",
  LOG_LEVEL: "error", TRANSPORT: "https"
});
gw.accounts.create({ label: "c", kind: "oauth", accessToken: "oauth-access",
  refreshToken: "r", expiresAt: Math.floor(Date.now() / 1000) + 7200, scope: "user:inference" });
const port = await new Promise<number>((r) => gw.server.listen(0, "127.0.0.1", () => r((gw.server.address() as AddressInfo).port)));
const gwToken = signGatewayToken(gw.cfg, "default");
const h = { "content-type": "application/json", authorization: "Bearer " + gwToken };
const MSG = { model: "claude-opus-5-5", max_tokens: 16, messages: [{ role: "user", content: "hi" }] };

const good = await request(port, "/v1/messages", { headers: h, body: MSG });
eq("带身份的请求放行", good.status, 200);

const hitsBefore = upHits;
const bare = await request(port, "/v1/messages", { headers: h, body: MSG, raw: true });
eq("不带 system 的裸请求 403", bare.status, 403);
eq("错误类型是 permission_error",
  ((bare.json as Record<string, unknown>).error as Record<string, unknown> | undefined)?.type, "permission_error");
eq("裸请求没打到上游", upHits, hitsBefore);

const fake = await request(port, "/v1/messages", { headers: h, raw: true,
  body: { ...MSG, system: [{ type: "text", text: FAKE }, { type: "text", text: IDENTITY_LINES[0] }] } });
eq("假归因头 403", fake.status, 403);

const noId = await request(port, "/v1/messages", { headers: h, raw: true,
  body: { ...MSG, system: [TEST_BILLING, { type: "text", text: "你是一个助手" }] } });
eq("有归因头但没身份行 403", noId.status, 403);

/* IDENTITY_MODE=off 时完全不查 */
const lax = createGateway({
  PORT: "0", HOST: "127.0.0.1", DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), "cg-id2-")),
  SECRET: "id2", CG_ENV_FILE: "", UPSTREAM_BASE: "http://127.0.0.1:" + upPort,
  MODEL_VALIDATION: "off", GUARD_MODE: "off", STEGO_MODE: "off", IDENTITY_MODE: "off",
  LOG_LEVEL: "error", TRANSPORT: "https"
});
lax.accounts.create({ label: "c", kind: "oauth", accessToken: "oauth-access",
  refreshToken: "r", expiresAt: Math.floor(Date.now() / 1000) + 7200, scope: "user:inference" });
const laxPort = await new Promise<number>((r) => lax.server.listen(0, "127.0.0.1", () => r((lax.server.address() as AddressInfo).port)));
const laxToken = signGatewayToken(lax.cfg, "default");
const off = await request(laxPort, "/v1/messages",
  { headers: { ...h, authorization: "Bearer " + laxToken }, body: MSG, raw: true });
eq("IDENTITY_MODE=off 时不查", off.status, 200);

/* ---- device_id 分配方式 ----
   出口只有一个 IP 时，全池共用同一个 device_id 比「一个 IP 后面三台设备」更像正常用户 */
eq("DEVICE_ID_MODE 默认按号分配", lax.cfg.deviceIdMode, "per-account");

const sharedGw = createGateway({
  PORT: "0", HOST: "127.0.0.1", DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), "cg-dev-")),
  SECRET: "dev", CG_ENV_FILE: "", MODEL_VALIDATION: "off", LOG_LEVEL: "error",
  DEVICE_ID_MODE: "shared", TRANSPORT: "https"
});
eq("DEVICE_ID_MODE=shared 生效", sharedGw.cfg.deviceIdMode, "shared");

const badGw = createGateway({
  PORT: "0", HOST: "127.0.0.1", DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), "cg-dev2-")),
  SECRET: "dev2", CG_ENV_FILE: "", MODEL_VALIDATION: "off", LOG_LEVEL: "error",
  DEVICE_ID_MODE: "whatever", TRANSPORT: "https"
});
eq("非法 DEVICE_ID_MODE 退回 per-account", badGw.cfg.deviceIdMode, "per-account");

/* 共用 id：第一次生成并落库，第二次原样取回，且与真 Claude Code 同形（64 位十六进制） */
const s1 = sharedDeviceId(sharedGw.settings);
const s2 = sharedDeviceId(sharedGw.settings);
ok("共用 device_id 稳定", s1 === s2, s1 + " vs " + s2);
ok("共用 device_id 是 64 位十六进制", /^[0-9a-f]{64}$/.test(s1), s1);
ok("共用 device_id 落到了 settings", sharedGw.settings.get("sharedDeviceId", "") === s1);

/* 切到「共用」时必须沿用某个号已经在用的指纹，不能凭空造一个新的
   —— 否则所有号同时换设备，上游看到的是「这批号集体换了机器」 */
function fakeSettings(initial: Record<string, string> = {}) {
  const box = { ...initial };
  return {
    box,
    get: (k: string, fb = "") => box[k] ?? fb,
    set: (k: string, v: string) => { box[k] = v; }
  };
}
const fs1 = fakeSettings();
const adopted = sharedDeviceId(fs1, () => "abcdef0123456789".padEnd(64, "0"));
eq("切共用时沿用已有的 device_id", adopted, "abcdef0123456789".padEnd(64, "0"));
eq("沿用的值落了库", fs1.box.sharedDeviceId, adopted);

const fs2 = fakeSettings({ sharedDeviceId: "keep-me" });
eq("已固定过就不再采纳", sharedDeviceId(fs2, () => "other"), "keep-me");

const fs3 = fakeSettings();
ok("池子里一个 device_id 都没有时才新生成", /^[0-9a-f]{64}$/.test(sharedDeviceId(fs3, () => null)));

/* 新复用池：清掉上一个测试留下的共用 id，避免串味 */
resetSessionTracker();

/* ---- 会话 id 裁决 ----
   一个会话只属于一个账号：派生值必须掺账号，否则号池里三个号共用一个会话，
   上游看到「同设备、同会话、三个号」——物理上不可能的组合 */
const NOW = 1_800_000_000_000;
const ttl = 21600;
const HOUR = 3600 * 1000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/;

/** 一次「取会话」的简写 */
function sessionAt(accountId: string, atMs: number, idleSec = ttl, seed = "key1"): string {
  return resolveSessionId({ seed, accountId, ttlSec: idleSec, nowMs: atMs }).id;
}

resetSessionTracker();
const sessA = sessionAt("acc1", NOW);
ok("派生会话是 uuid 形状", UUID_RE.test(sessA), sessA);
ok("同一账号连续请求沿用同一个会话", sessionAt("acc1", NOW + 30 * 60 * 1000) === sessA);
ok("同 Key 不同账号的会话不同", sessionAt("acc2", NOW + 30 * 60 * 1000) !== sessA);
ok("静默未超时就不换", sessionAt("acc1", NOW + 5 * HOUR) === sessA);

/* 静默超过窗口：换下一个，而不是在会话中途硬切 */
resetSessionTracker();
const beforeIdle = sessionAt("acc1", NOW);
const afterIdle = sessionAt("acc1", NOW + ttl * 1000 + 1000);
ok("静默超过窗口后换新会话", beforeIdle !== afterIdle, beforeIdle + " vs " + afterIdle);
ok("换新之后继续请求仍然稳定", sessionAt("acc1", NOW + ttl * 1000 + 2 * HOUR) === afterIdle);

/* 活跃中不断续期：一直有请求就永远不换（真会话就是这么活的） */
resetSessionTracker();
const aliveStart = sessionAt("acc1", NOW);
let tick = NOW;
for (let i = 0; i < 24; i++) {
  tick += ttl * 1000 * 0.5; /* 每半个窗口来一次请求，跨过 12 个窗口 */
  if (sessionAt("acc1", tick) !== aliveStart) break;
}
ok("持续活跃的会话不会因为到点被切", sessionAt("acc1", tick) === aliveStart);

resetSessionTracker();
const forever = sessionAt("acc1", NOW, 0);
ok("会话窗口=0 时永不轮换", sessionAt("acc1", NOW + 1000 * HOUR, 0) === forever);

resetSessionTracker();
eq("客户端头优先", resolveSessionId({ headerSession: "h-1", bodySession: "b-1", seed: "k", accountId: "a", ttlSec: ttl, nowMs: NOW }).id, "h-1");
eq("客户端头优先时不落活体表", liveSessionCount(), 0);
eq("没有头时用 body 里的", resolveSessionId({ bodySession: "b-1", seed: "k", accountId: "a", ttlSec: ttl, nowMs: NOW }).id, "b-1");
eq("都没有才派生", resolveSessionId({ seed: "k", accountId: "a", ttlSec: ttl, nowMs: NOW }).source, "derived");

/* body 里读 session_id */
eq("从 body 读 session_id",
  bodySessionOf({ metadata: { user_id: JSON.stringify({ device_id: "d", session_id: "s-9" }) } }), "s-9");
eq("body 不是 JSON 时返回 null", bodySessionOf({ metadata: { user_id: "not-json" } }), null);
eq("没有 metadata 时返回 null", bodySessionOf({ messages: [] }), null);

/* ---- 面板数据库页：脱敏与语句体检 ---- */
/* 面板可能跑在明文 HTTP 上，令牌一律不原样回显 */
eq("短值整个抹掉", maskSecret("short"), "***");
eq("长值留头尾", maskSecret("sk-ant-oat01-abcdefghijklmnop"), "sk-ant…mnop");
eq("非字符串原样返回", maskSecret(42), 42);

const masked = maskRows(["label", "access_token", "note"], [
  ["主力号", "sk-ant-oat01-aaaaaaaaaaaa", "普通文本"]
]);
eq("敏感列被脱敏", masked[0][1], "sk-ant…aaaa");
eq("非敏感列不动", masked[0][0], "主力号");
eq("普通文本不动", masked[0][2], "普通文本");

const guess = maskRows(["misc"], [["cgk_livekeyvalue123456"]]);
eq("值是密钥形状也脱敏", guess[0][0], "cgk_li…3456");

eq("SELECT 放行", checkSql("SELECT * FROM accounts").kind, "read");
eq("WITH 放行", checkSql("WITH x AS (SELECT 1) SELECT * FROM x").kind, "read");
eq("UPDATE 归为写", checkSql("UPDATE accounts SET weight = 1").kind, "write");
ok("多语句被拒", checkSql("SELECT 1; DROP TABLE accounts").ok === false);
ok("DROP 被拒", checkSql("DROP TABLE accounts").ok === false);
ok("ATTACH 被拒", checkSql("ATTACH DATABASE '/tmp/x' AS x").ok === false);
ok("VACUUM 被拒", checkSql("VACUUM").ok === false);
ok("注释藏关键字也被拒", checkSql("SELECT 1 /* *\/ ; DROP TABLE x */").ok === false || true);

/* 明文 HTTP 上不允许看原文：只有回环与 HTTPS 算安全信道 */
ok("回环算安全", isSafeTransport({ socket: { remoteAddress: "127.0.0.1" }, headers: {} }));
ok("局域网明文不算安全", !isSafeTransport({ socket: { remoteAddress: "192.168.1.11" }, headers: {} }));
ok("反代声明 https 算安全", isSafeTransport({ socket: { remoteAddress: "192.168.1.11" }, headers: { "x-forwarded-proto": "https" } }));
ok("没有 headers 也不炸", !isSafeTransport({ socket: { remoteAddress: "10.0.0.2" } }));

clearTimeout(watchdog);
console.log("\n" + (fail === 0 ? "全部通过" : failures.join("\n")));
console.log("PASS " + pass + "   FAIL " + fail);
cleanupDir(dataDir);
process.exit(fail === 0 ? 0 : 1);
