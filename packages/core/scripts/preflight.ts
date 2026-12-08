#!/usr/bin/env node
/**
 * 升级预检：在**库的副本**上跑一遍自动迁移，把要发生的事先看清楚。
 *
 * 用法：
 *   node --experimental-strip-types packages/core/scripts/preflight.ts <gateway.db 路径>
 *
 * 它做三件事：
 *   1. 把目标库（含 -wal）复制到临时目录 —— 原库一个字都不动
 *   2. 在副本上打开（触发声明式迁移）
 *   3. 打印：本次会加哪些列/索引、结构版本、每张表的行数
 *
 * 结论怎么读：
 *   · 只有 create-index / add-column → 纯增量，升级安全
 *   · 出现 warn → 看一眼是什么（类型不一致、多余列），通常也不影响
 *   · 崩了 → 原库没动过，别升级，把输出发出来
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { openDatabase } from "../src/store/db.ts";

const src = process.argv[2];
if (!src) {
  console.error("用法：preflight.ts <gateway.db 路径>");
  process.exit(2);
}
if (!fs.existsSync(src)) {
  console.error("找不到文件：" + src);
  process.exit(2);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cg-preflight-"));
/* 主库与 -wal 都要拷：只拷 .db 会看不到最近那段已提交的数据 */
for (const suffix of ["", "-wal", "-shm"]) {
  const from = src + suffix;
  if (fs.existsSync(from)) fs.copyFileSync(from, path.join(tmp, "gateway.db" + suffix));
}

const before = (() => {
  try {
    const names = fs.readdirSync(tmp).filter((n) => n.startsWith("gateway.db"));
    return names.map((n) => n + " " + Math.round(fs.statSync(path.join(tmp, n)).size / 1024) + "KB").join(" / ");
  } catch {
    return "?";
  }
})();

console.log("=== 预检 ===");
console.log("源文件：" + path.resolve(src));
console.log("副本：" + before);
console.log("");

const db = openDatabase(tmp, "full");
const m = db.migration();

const changed = m.steps.filter((s) => s.action !== "create-index");
const indexes = m.steps.filter((s) => s.action === "create-index");
const warns = m.steps.filter((s) => s.action === "warn");

console.log("结构版本：" + m.version);
console.log("变更：" + (changed.length ? changed.length + " 项" : "无（库已是目标结构）"));
for (const s of changed.slice(0, 40)) console.log("  · " + s.action + " " + s.detail);
console.log("索引检查：" + indexes.length + " 个已就绪");
for (const w of warns) console.log("  ! " + w.detail);

console.log("");
console.log("行数：");
const tables = db.raw
  .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
  .all() as unknown as Array<{ name: string }>;
for (const t of tables) {
  const n = db.raw.prepare('SELECT COUNT(*) AS n FROM "' + t.name.replace(/"/g, '""') + '"').get() as unknown as { n: number };
  console.log("  " + t.name.padEnd(22) + n.n);
}
db.close();

console.log("");
console.log(warns.length ? "结论：可以升级，但有 " + warns.length + " 条提示需要看一眼（上面以 ! 开头）" : "结论：纯增量变更，可以升级");
fs.rmSync(tmp, { recursive: true, force: true });
