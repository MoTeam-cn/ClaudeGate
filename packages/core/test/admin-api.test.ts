#!/usr/bin/env node
/**
 * 管理接口 action 门面（/admin/api）的契约测试。
 *
 * 控制台浏览器走的是 apps/api 的 /api/* REST 门面，那条在 apps/api/test/app.test.ts 里验。
 * 这一份只钉 core 这一层自己的规矩：
 *   - 没有管理员令牌一律 401（不能因为「action 名字对」就放行）
 *   - GET 与 POST 是两个互不相通的处理器集合，用 GET 点一个 POST 动作必须落空
 *   - 未知 action 回 400 而不是 500 / 静默成功
 *   - 建号 → 列表 → 改名 → 删除 这条最基本的链路
 *
 * 运行：node test/admin-api.test.ts
 */
import os from "node:os";
import path from "node:path";
import fs from "node:fs";

import { createGateway } from "../src/server.ts";
import { request, requestForm, getText, asRecord } from "./helpers/client.ts";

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

const watchdog = setTimeout(() => { console.log("\n!! 超时"); process.exit(3); }, 60000);

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "cg-admin-"));
const ADMIN = "admin-api-test-key-0123456789";
const gw = createGateway({
  PORT: "0", HOST: "127.0.0.1", DATA_DIR: dataDir, ADMIN_TOKEN: ADMIN,
  IP_CHECK: "off", TOKEN_AUTO_REFRESH: "off", LOG_LEVEL: "error", CG_ENV_FILE: ""
});
const addr = await gw.listen(0, "127.0.0.1");
const port = addr.port;
const H = { "x-admin-token": ADMIN };

/* ================= A. 鉴权 ================= */
console.log("\n=== A. 鉴权 ===");
eq("没有令牌 /admin/api 401", (await getText(port, "/admin/api?action=overview")).status, 401);
eq("令牌错 401", (await getText(port, "/admin/api?action=overview", { "x-admin-token": "wrong" })).status, 401);
eq("令牌对 200", (await getText(port, "/admin/api?action=overview", H)).status, 200);
ok("query 传 key 也认（老面板的用法）",
  (await getText(port, "/admin/api?action=overview&key=" + ADMIN)).status === 200);
eq("POST 没令牌也 401",
  (await request(port, "/admin/api?action=account.create", { body: { kind: "apikey", secret: "x" } })).status, 401);

/* ================= B. GET / POST 不互通 ================= */
console.log("\n=== B. GET 与 POST 分离 ===");
/* account.create 只登记在 handlePost 里，用 GET 点它必须落空 */
const wrongVerb = await getText(port, "/admin/api?action=account.create", H);
eq("用 GET 点 POST 动作 —— 400", wrongVerb.status, 400);
ok("回的是 unknown_action", String(asRecord(wrongVerb.json).error).includes("unknown") ||
  JSON.stringify(wrongVerb.json).includes("unknown_action"), wrongVerb.text.slice(0, 120));

/* overview 只登记在 handleGet 里，用 POST 点它同样要落空 */
const wrongVerb2 = await request(port, "/admin/api?action=overview", { headers: H, body: {} });
eq("用 POST 点 GET 动作 —— 400", wrongVerb2.status, 400);

/* ================= C. 未知 action ================= */
console.log("\n=== C. 未知 action ===");
const bogus = await getText(port, "/admin/api?action=nope.nope", H);
eq("未知 action 400", bogus.status, 400);
const bogusPost = await request(port, "/admin/api?action=nope.nope", { headers: H, body: {} });
eq("未知 action（POST）400", bogusPost.status, 400);

/* ================= D. 基本链路 ================= */
console.log("\n=== D. 建号 → 列表 → 改名 → 删除 ===");
const created = await request(port, "/admin/api?action=account.create", {
  headers: H, body: { kind: "apikey", secret: "sk-ant-admin-api-test", label: "门面测试号" }
});
eq("建号 200", created.status, 200);
const accId = String(asRecord(asRecord(created.json).data).id ?? "");
ok("拿到账号 id", accId.startsWith("acc_"), accId);

const listed = await getText(port, "/admin/api?action=accounts", H);
const rows = asRecord(listed.json).data;
ok("列表里能看到它", Array.isArray(rows) && rows.some((r) => asRecord(r).id === accId),
  String(JSON.stringify(rows)).slice(0, 120));
ok("列表不回传凭据原文", !JSON.stringify(listed.json).includes("sk-ant-admin-api-test"));

const renamed = await request(port, "/admin/api?action=account.update", {
  headers: H, body: { id: accId, label: "改过的名字" }
});
eq("改名 200", renamed.status, 200);
eq("改名生效", asRecord(asRecord(renamed.json).data).label, "改过的名字");

const removed = await request(port, "/admin/api?action=account.delete", { headers: H, body: { id: accId } });
eq("删除 200", removed.status, 200);
const after = await getText(port, "/admin/api?action=accounts", H);
const afterRows = asRecord(after.json).data;
ok("删完之后列表里没了", Array.isArray(afterRows) && !afterRows.some((r) => asRecord(r).id === accId));

/* ================= E. 坏 body 不能让服务挂掉 ================= */
console.log("\n=== E. 坏请求体 ===");
/* 管理接口只收 JSON。收到 form 编码时应当回一个错误信封，
   而不是把异常抛到事件循环里 —— 那样整个网关就跟着停了。 */
const badBody = await requestForm(port, "/admin/api?action=account.create&key=" + ADMIN, "kind=apikey&secret=x");
ok("坏 body 回错误信封而不是崩", badBody.status >= 400 && badBody.status < 600, "status=" + badBody.status);
const stillAlive = await getText(port, "/admin/api?action=overview", H);
eq("之后服务照常работает".replace("работает", "工作"), stillAlive.status, 200);

clearTimeout(watchdog);
await gw.close();
try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* 忽略 */ }

console.log("\n" + (fail === 0 ? "全部通过" : "有失败"));
console.log("PASS " + pass + "   FAIL " + fail);
if (fail) {
  console.log("\n失败明细：");
  for (const f of failures) console.log("  - " + f);
}
process.exit(fail ? 1 : 0);
