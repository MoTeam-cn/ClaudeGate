/**
 * 曲线回填。
 *
 * RPM/TPM 桶是内存态，重启清零本身没错；错的是「重启后曲线全空」——
 * 明细一直在 request_logs 里，只要有索引，重建一小时的数据不值得省。
 *
 * 这里钉三件事：按时间升序进桶（乱序会拆桶）、秒级老数据要认、空库不炸。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { openDatabase } from "../src/store/db.ts";
import { createMetrics, warmMetrics } from "../src/store/metrics.ts";
import { dbTable } from "../src/store/orm/index.ts";

let pass = 0;
let fail = 0;
function eq(name: string, actual: unknown, expected: unknown): void {
  const ok = actual === expected;
  if (ok) {
    pass++;
    console.log("  PASS " + name);
  } else {
    fail++;
    console.log("  FAIL " + name + " :: expected=" + JSON.stringify(expected) + " actual=" + JSON.stringify(actual));
  }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cg-warm-"));
const db = openDatabase(path.join(dir, "t"), "full");
const logs = dbTable<Record<string, unknown>>(db, "request_logs");

const now = Date.now();
const MIN = 60_000;
const insert = (i: number, ts: number, tokensIn: number, accountId: string | null): void => {
  logs.insert({
    id: "r" + i,
    ts,
    api_key_name: "本机 claude",
    account_id: accountId,
    account_label: accountId ? "主力号" : null,
    model: "claude-opus-5-5",
    status: 200,
    outcome: "ok",
    duration_ms: 120,
    stream: 0,
    prompt_tokens: tokensIn,
    completion_tokens: 10
  });
};

/* 三分钟窗口，每分钟 2 条：50 + 30 / 20 + 10 / 5 + 5 tokens */
let seq = 0;
for (let m = 3; m >= 1; m--) {
  const base = now - m * MIN + 5_000;
  insert(seq++, base, 50, "a1");
  insert(seq++, base + 1_000, 30, "a1");
  insert(seq++, base + 2_000, 20, null);
  insert(seq++, base + 3_000, 10, "a1");
  insert(seq++, base + 4_000, 5, "a1");
  insert(seq++, base + 5_000, 5, null);
}

console.log("=== 回填 ===");
const metrics = createMetrics();
const before = metrics.snapshot();
eq("回填前曲线是空的", before.minute.length, 0);

const n = warmMetrics(metrics, db.raw, now - 60 * MIN);
eq("回填条数与库里一致", n, 18);

const snap = metrics.snapshot();
eq("分钟桶建起来了", snap.minute.length >= 3, true);
const total = snap.minute.reduce((a, b) => a + b.requests, 0);
eq("请求数合得上", total, 18);
const tokens = snap.minute.reduce((a, b) => a + b.tokensIn + b.tokensOut, 0);
eq("token 数合得上", tokens, (50 + 30 + 20 + 10 + 5 + 5) * 3 + 10 * 18);

console.log("=== 升序才不拆桶 ===");
const ats = snap.minute.map((b) => b.at);
eq("桶时间严格递增（没有乱序拆桶）", ats.every((v, i) => i === 0 || v > ats[i - 1]!), true);
eq("同一分钟只出一个桶", new Set(ats.map((a) => Math.floor(a / MIN))).size, ats.length);

console.log("=== 链路也跟着回来 ===");
eq("最近链路非空", snap.traces.length > 0, true);
eq("链路最新在前", snap.traces[0]!.at >= snap.traces[snap.traces.length - 1]!.at, true);
eq("没有账号的请求标成未出网", snap.traces.some((t) => t.forwarded === false), true);

console.log("=== 秒级老数据 ===");
const db2 = openDatabase(path.join(dir, "old"), "full");
const logs2 = dbTable<Record<string, unknown>>(db2, "request_logs");
logs2.insert({
  id: "s1",
  ts: Math.floor((now - 2 * MIN) / 1000),
  api_key_name: "老 Key",
  account_id: "a9",
  account_label: "旧号",
  model: "claude-opus-5-5",
  status: 200,
  outcome: "ok",
  stream: 0,
  prompt_tokens: 7,
  completion_tokens: 3
});
const m2 = createMetrics();
eq("秒级 ts 也回填了", warmMetrics(m2, db2.raw, now - 60 * MIN), 1);
eq("秒级 ts 换算成毫秒", m2.snapshot().minute[0]!.at > 1.7e12, true);

console.log("=== 空库 ===");
const db3 = openDatabase(path.join(dir, "empty"), "full");
eq("空库回填 0 条且不抛", warmMetrics(createMetrics(), db3.raw, now - 60 * MIN), 0);

db.close();
db2.close();
db3.close();
console.log("\nPASS " + pass + "   FAIL " + fail);
process.exit(fail === 0 ? 0 : 1);
