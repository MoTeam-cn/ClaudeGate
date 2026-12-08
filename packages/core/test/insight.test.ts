/**
 * 告警 / 风控信号 / 额度折算。
 *
 * 这三块都是「算错也不会报错」的类型，所以要钉住关键性质：
 *   · 告警：命中发一次、冷却期内不重复、条件消失发恢复
 *   · 信号：状态分类正确、小样本不被放大成异常
 *   · 折算：跨窗口重置的区间必须丢弃（否则算出的容量会偏小）
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { openDatabase } from "../src/store/db.ts";
import { createAlertStore } from "../src/alerts/store.ts";
import { failureBuckets, anomalies, timeline } from "../src/analytics/signals.ts";
import { recordSamples, accountInsight } from "../src/analytics/quota-insight.ts";
import { builtinModels } from "../src/pricing/table.ts";
import { costOf } from "../src/pricing/cost.ts";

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

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cg-insight-"));
const db = openDatabase(dir);

console.log("=== 告警存储 ===");
const store = createAlertStore(db);
store.seed();
ok("默认规则已种下", store.rules().length >= 5);
store.seed();
ok("种两次不会重复", store.rules().length === 6, String(store.rules().length));

const ch = store.saveChannel({ url: "https://example.com/hook", enabled: true });
ok("通道能建", !!ch.id);
const rule = store.rules()[0]!;
store.saveRule({ id: rule.id, threshold: 5 });
eq("规则能改", store.rules().find((r) => r.id === rule.id)?.threshold, 5);

const ev = store.addEvent({ ruleId: rule.id, kind: rule.kind, payload: '{"a":1}' });
ok("事件能落库", !!store.openEvent(rule.id));
ok("冷却查询能命中", store.recentEvent(rule.id, Math.floor(Date.now() / 1000) - 60) !== null);
store.resolveEvent(ev.id);
ok("恢复后不再是 open", store.openEvent(rule.id) === null);
store.markNotified(ev.id, null);
ok("标记已通知", store.events(10).find((e) => e.id === ev.id)?.notified === true);

console.log("=== 风控信号 ===");
const now = Date.now();
const ins = db.raw.prepare(
  "INSERT INTO request_logs (id, ts, outcome, status, account_id, account_label, model, prompt_tokens, completion_tokens, cache_creation_tokens, cache_read_tokens) VALUES (?,?,?,?,?,?,?,?,?,?,?)"
);
const add = (ts: number, outcome: string, status: number | null, account: string | null, model = "claude-opus-5-5") =>
  ins.run("r" + Math.random().toString(36).slice(2), ts, outcome, status, account, account, model, 1000, 500, 0, 0);

/* 最近 24h：a1 全失败；前 24h：a1 全成功 —— 应被判为异常 */
for (let i = 0; i < 10; i++) add(now - 3_600_000, "error", 429, "a1");
for (let i = 0; i < 10; i++) add(now - 40 * 3_600_000, "ok", 200, "a1");

const buckets = failureBuckets(db, { from: now - 86_400_000, to: now, groupBy: "account" });
eq("失败按账号分桶", buckets.length, 1);
eq("429 计入 r429", buckets[0]!.r429, 10);

const anom = anomalies(db, now);
ok("异常账号被识别", anom.length === 1 && anom[0]!.accountId === "a1");
ok("涨幅为正", anom[0]!.delta > 0);

const tl = timeline(db, { from: now - 86_400_000, to: now });
ok("时间线有 429 事件", tl.some((e) => e.kind === "429"));

console.log("=== 额度折算 ===");
/* a2：两次采样 20% → 30%，期间花了 $1 → 100% 应该是 $10 */
const t0 = now - 3 * 3_600_000;
const t1 = now - 2 * 3_600_000;
recordSamples(db, [
  { accountId: "a2", ts: t0, window: "five_hour", utilization: 0.2, resetsAt: 999 },
  { accountId: "a2", ts: t1, window: "five_hour", utilization: 0.3, resetsAt: 999 }
]);
/* 期间一次请求：Opus 5.5，输入 250k → 250000 × 4 / 1e6 = $1 */
db.raw.prepare(
  "INSERT INTO request_logs (id, ts, outcome, status, account_id, account_label, model, prompt_tokens, completion_tokens, cache_creation_tokens, cache_read_tokens) VALUES (?,?,?,?,?,?,?,?,?,?,?)"
).run("x1", t0 + 60_000, "ok", 200, "a2", "a2", "claude-opus-5-5", 250_000, 0, 0, 0);

const pricing = {
  models: () => builtinModels(),
  price: () => null,
  cost: (m: string, u: never) => costOf(builtinModels(), m, u),
  state: () => ({}),
  setOverride: () => ({}),
  clearOverride: () => ({}),
  reload: async () => ({}),
  start: () => undefined,
  stop: () => undefined,
  importTable: () => ({ ok: true, changed: 0 })
} as unknown as Parameters<typeof accountInsight>[1];

const insight = accountInsight(
  db,
  pricing,
  { id: "a2", label: "二号", plan: "max", windows: { five_hour: { utilization: 0.3, resetsAt: 999 } } },
  now
);
const w = insight.windows[0]!;
ok("采到 2 个样本", w.samples === 2);
/* Δu = 10%，期间 $1 → 容量 $10 = 10e6 微美元 */
eq("容量折算出 $10", w.capacityMicroUsd, 10_000_000);
eq("已用金额算出来", w.usedMicroUsd > 0, true);

console.log("=== 跨窗口重置要丢弃 ===");
recordSamples(db, [
  { accountId: "a3", ts: now - 100_000, window: "five_hour", utilization: 0.5, resetsAt: 111 },
  { accountId: "a3", ts: now - 50_000, window: "five_hour", utilization: 0.9, resetsAt: 222 }
]);
const i3 = accountInsight(
  db,
  pricing,
  { id: "a3", label: "三号", plan: "pro", windows: { five_hour: { utilization: 0.9, resetsAt: 222 } } },
  now
);
eq("重置边界上的区间不参与折算", i3.windows[0]!.capacityMicroUsd, null);

db.close();
console.log("\nPASS " + pass + "   FAIL " + fail);
process.exit(fail === 0 ? 0 : 1);
