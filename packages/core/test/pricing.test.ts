/**
 * 定价与计费。
 *
 * 这部分错一个数就是「账本全错」，所以每个公式都单独钉住：
 * 归一化、查价兜底、分档、cache 派生价、金额精度。
 */
import { builtinModels } from "../src/pricing/table.ts";
import { cacheRates, costOf, findPrice, normalizeModel, priceFor } from "../src/pricing/cost.ts";
import { validateTable } from "../src/pricing/remote.ts";
import { builtinTable } from "../src/pricing/table.ts";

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

console.log("=== 模型 id 归一化 ===");
eq("去日期后缀", normalizeModel("claude-opus-5-5-20260101"), "claude-opus-5-5");
eq("去 1m 标记", normalizeModel("claude-opus-5-5[1m]"), "claude-opus-5-5");
eq("去厂商前缀", normalizeModel("anthropic/claude-sonnet-4-5"), "claude-sonnet-4-5");
eq("大小写", normalizeModel("Claude-Opus-5-5"), "claude-opus-5-5");
eq("空值", normalizeModel(null), "");

console.log("=== 查价 ===");
const models = builtinModels();
ok("精确命中", findPrice(models, "claude-opus-5-5")?.label === "Claude Opus 5.5");
ok("带日期命中", findPrice(models, "claude-opus-5-5-20260101") !== null);
ok("未知模型返回 null", findPrice(models, "gpt-4o") === null);
ok("前缀兜底（thinking 变体）", findPrice(models, "claude-opus-5-5-thinking")?.id === "claude-opus-5-5");

console.log("=== cache 派生价 ===");
const opus55 = findPrice(models, "claude-opus-5-5")!;
const r55 = cacheRates(opus55);
eq("cache 读（5.x 是特例，官方给 0.2）", r55.read, 0.2);
eq("cache 写 5m = input×1.25", r55.write5m, 5);
eq("cache 写 1h = input×2", r55.write1h, 8);
const fable5 = findPrice(models, "claude-fable-5")!;
eq("Fable 5 的 cache 读是 1.00（恰好等于 0.1x）", cacheRates(fable5).read, 1);
const sonnet55 = findPrice(models, "claude-sonnet-5-5")!;
eq("Sonnet 5.5 的 cache 读 0.1（不是 0.2）", cacheRates(sonnet55).read, 0.1);

console.log("=== 分档 ===");
const haiku = findPrice(models, "claude-haiku-5-5")!;
eq("≤100k 走低档", priceFor(haiku, 50_000).input, 0.1);
eq(">100k 走高挡", priceFor(haiku, 100_001).input, 0.5);
eq("边界 100000 算低档", priceFor(haiku, 100_000).input, 0.1);

console.log("=== 金额 ===");
/* Opus 5.5：input 4 / output 20 / cache 写 5 / cache 读 0.4 */
const c1 = costOf(models, "claude-opus-5-5", {
  promptTokens: 1_000_000,
  completionTokens: 0,
  cacheCreationTokens: 0,
  cacheReadTokens: 0
});
eq("纯输入 1M = $4", c1.microUsd, 4_000_000);
ok("有价不算 unpriced", c1.unpriced === false);

const c2 = costOf(models, "claude-opus-5-5", {
  promptTokens: 0,
  completionTokens: 1_000_000,
  cacheCreationTokens: 0,
  cacheReadTokens: 0
});
eq("纯输出 1M = $20", c2.microUsd, 20_000_000);

const c3 = costOf(models, "claude-opus-5-5", {
  promptTokens: 0,
  completionTokens: 0,
  cacheCreationTokens: 1_000_000,
  cacheReadTokens: 0
});
eq("cache 写 1M（5m）= $5", c3.microUsd, 5_000_000);

const c4 = costOf(models, "claude-opus-5-5", {
  promptTokens: 0,
  completionTokens: 0,
  cacheCreationTokens: 1_000_000,
  cacheReadTokens: 0
}, "1h");
eq("cache 写 1M（1h）= $8", c4.microUsd, 8_000_000);

const c5 = costOf(models, "claude-opus-5-5", {
  promptTokens: 0,
  completionTokens: 0,
  cacheCreationTokens: 0,
  cacheReadTokens: 1_000_000
});
eq("cache 读 1M = $0.2（Opus 5.5 的官方价）", c5.microUsd, 200_000);

const c6 = costOf(models, "gpt-4o", {
  promptTokens: 1000,
  completionTokens: 1000,
  cacheCreationTokens: 0,
  cacheReadTokens: 0
});
eq("未知模型金额记 0", c6.microUsd, 0);
ok("未知模型标 unpriced", c6.unpriced === true);

/* 2000 输入 + 500 输出，Opus 5.5：2000×4 + 500×20 = 8000+10000 = 18000 微美元 */
const c7 = costOf(models, "claude-opus-5-5", {
  promptTokens: 2000,
  completionTokens: 500,
  cacheCreationTokens: 0,
  cacheReadTokens: 0
});
eq("混合计费精确", c7.microUsd, 18_000);

console.log("=== 表校验 ===");
ok("内置表通过校验", validateTable(builtinTable()) === null);
ok("schema 不对要拒", validateTable({ ...builtinTable(), schema: 2 }) !== null);
ok("缺 asOf 要拒", validateTable({ ...builtinTable(), asOf: "" }) !== null);
ok("单价为 0 要拒", validateTable({
  ...builtinTable(),
  models: [{ id: "x", label: "X", input: 0, output: 1 }]
}) !== null);
ok("单价离谱要拒", validateTable({
  ...builtinTable(),
  models: [{ id: "x", label: "X", input: 1, output: 99999 }]
}) !== null);
ok("模型数骤降要拒", validateTable(
  { ...builtinTable(), models: builtinTable().models.slice(0, 2) },
  builtinTable()
) !== null);
ok("正常的新表能过", validateTable({ ...builtinTable(), asOf: "2026-12-09T00:00:00Z" }, builtinTable()) === null);

console.log("\nPASS " + pass + "   FAIL " + fail);
process.exit(fail === 0 ? 0 : 1);
