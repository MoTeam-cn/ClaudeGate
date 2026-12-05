#!/usr/bin/env node
/**
 * 模板注册的多语言校验。
 * 运行：node test/templates.test.ts
 *
 * 要求：manifest.json 的 name / description 必须 zh-CN 与 en-US 都写全，
 * 缺一种就不给注册（valid=false，并说明缺哪项），且不能启用/切换。
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { createTemplateRegistry } from "#api/templates/registry";

let pass = 0;
let fail = 0;
const failures: string[] = [];

function ok(name: string, cond: boolean, detail?: string): void {
  if (cond) {
    pass++;
    console.log("  PASS  " + name);
  } else {
    fail++;
    const line = name + (detail ? " :: " + detail : "");
    failures.push(line);
    console.log("  FAIL  " + line);
  }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cg-tpl-"));
const builtinDir = path.join(tmp, "builtin");
const userDir = path.join(tmp, "user");
fs.mkdirSync(builtinDir, { recursive: true });
fs.mkdirSync(userDir, { recursive: true });

function writeBuiltin(manifest: unknown): void {
  fs.writeFileSync(path.join(builtinDir, "index.html"), "<!doctype html><title>builtin</title>");
  fs.writeFileSync(path.join(builtinDir, "manifest.json"), JSON.stringify(manifest));
}
writeBuiltin({
  id: "default",
  version: "1.0.0",
  name: { "zh-CN": "默认控制台", "en-US": "Default console" },
  description: { "zh-CN": "中文说明", "en-US": "English description" }
});

/** 造一个用户模板目录 */
function addUser(id: string, manifest: Record<string, unknown>): void {
  const dir = path.join(userDir, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "index.html"), "<!doctype html><title>" + id + "</title>");
  fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify(manifest));
}

const store = new Map<string, string>();
const settings = {
  get: (k: string, f?: string) => (store.has(k) ? store.get(k) : f),
  set: (k: string, v: string) => void store.set(k, v)
};

const reg = createTemplateRegistry({ builtinDir, userDir, settings });

console.log("=== 模板注册：manifest 多语言校验 ===");

/* 1) 双语齐全 → 注册成功 */
addUser("ok-tpl", {
  version: "2.1.0",
  author: "me",
  name: { "zh-CN": "我的控制台", "en-US": "My console" },
  description: { "zh-CN": "一句话", "en-US": "One line" }
});
{
  const e = reg.get("ok-tpl");
  ok("双语齐全的模板注册成功", !!e && e.valid, JSON.stringify(e));
  ok("名字按语言可取", e?.nameI18n?.["zh-CN"] === "我的控制台" && e?.nameI18n?.["en-US"] === "My console");
  ok("描述按语言可取", e?.descriptionI18n?.["en-US"] === "One line");
}

/* 2) 老的字符串写法（单语）→ 不合格 */
addUser("legacy-tpl", { name: "老模板", description: "只有中文" });
{
  const e = reg.get("legacy-tpl");
  ok("字符串写法判为不合格", !!e && !e.valid, JSON.stringify(e?.valid));
  ok("原因里点名缺 en-US", /en-US/.test(e?.invalidReason ?? ""), e?.invalidReason);
  ok("不合格的模板不能切换", reg.activate("legacy-tpl") === false);
}

/* 3) 只缺 description.en-US → 不合格 */
addUser("half-tpl", {
  name: { "zh-CN": "半截", "en-US": "Half" },
  description: { "zh-CN": "只有中文描述" }
});
{
  const e = reg.get("half-tpl");
  ok("描述缺一种语言也判为不合格", !!e && !e.valid);
  ok("原因里点名 description.en-US", /description\.en-US/.test(e?.invalidReason ?? ""), e?.invalidReason);
}

/* 4) 合格的可以切换 */
{
  ok("合格的模板可以切换", reg.activate("ok-tpl") === true);
  ok("切换后 activeId 跟着变", reg.activeId() === "ok-tpl");
}

/* 5) 内置模板带双语（我们的 manifest 就是这么写的） */
{
  const b = reg.get("default");
  ok("内置模板双语可读", b?.nameI18n?.["en-US"] === "Default console", JSON.stringify(b?.nameI18n));
}

/* 清理 */
try {
  fs.rmSync(tmp, { recursive: true, force: true });
} catch {
  /* Windows 上偶尔删不掉，无所谓 */
}

console.log("\n" + (fail === 0 ? "PASS " + pass + "   FAIL 0" : "PASS " + pass + "   FAIL " + fail));
if (fail) {
  console.log("失败项：");
  for (const f of failures) console.log("  - " + f);
  process.exit(1);
}
