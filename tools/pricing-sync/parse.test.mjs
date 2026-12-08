/**
 * 解析器回归。官方改版式时这里先红。
 *
 * 只跑 fixture，不联网 —— CI 里稳定，本地也能随时跑。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { parsePricing, modelId, validate } from "./parse.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
let pass = 0;
let fail = 0;
function ok(name, cond, extra = "") {
  if (cond) {
    pass++;
    console.log("  PASS " + name);
  } else {
    fail++;
    console.log("  FAIL " + name + (extra ? " :: " + extra : ""));
  }
}
function eq(name, a, b) {
  ok(name, a === b, "want=" + JSON.stringify(b) + " got=" + JSON.stringify(a));
}

console.log("=== 模型名归一化 ===");
eq("Opus 5.5", modelId("Claude Opus 5.5"), "claude-opus-5-5");
eq("Sonnet 4.5", modelId("Claude Sonnet 4.5"), "claude-sonnet-4-5");
eq("单段版本", modelId("Claude Opus 4"), "claude-opus-4");

const html = fs.readFileSync(path.join(here, "fixtures", "pricing-2026-12-08.html"), "utf8");
const { models, warnings } = parsePricing(html);
console.log("=== 解析 fixture ===");
eq("解析出 4 个模型", models.length, 4);
eq("没有警告", warnings.length, 0);

const opus = models.find((m) => m.id === "claude-opus-5-5");
ok("Opus 5.5 在", !!opus);
eq("input 4", opus.input, 4);
eq("output 20", opus.output, 20);
ok("合规的不写 cacheWrite5m", opus.cacheWrite5m === undefined);
/* Opus 5.5 的 cache 读官方给 0.20，而 0.1x 会算成 0.4 —— 必须被单独记下来 */
eq("Opus 5.5 的 cacheRead 单独记下", opus.cacheRead, 0.2);

const fable = models.find((m) => m.id === "claude-fable-5");
ok("Fable 5 在", !!fable);
/* Fable 5：10 × 0.1 = 1，与官方一致，所以不该写覆盖值 */
ok("Fable 5 合规，不写 cacheRead", fable.cacheRead === undefined);

console.log("=== 校验 ===");
ok("合规表通过", validate({ models }) === null);
ok("空表要拒", validate({ models: [] }) !== null);
ok("单价为 0 要拒", validate({ models: [{ id: "x", input: 0, output: 1 }] }) !== null);
ok("模型数骤降要拒", validate({ models: models.slice(0, 1) }, { models }) !== null);

console.log("\nPASS " + pass + "   FAIL " + fail);
process.exit(fail === 0 ? 0 : 1);
