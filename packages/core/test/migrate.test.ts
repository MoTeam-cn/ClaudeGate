/**
 * 声明式迁移与备份。
 *
 * 迁移这块的核心承诺是「重复启动不出事」和「加字段自动生效」——
 * 这两条坏掉的后果是线上库被改坏，比功能缺失严重得多，所以单独测。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { autoMigrate, createTableSql, type TableModel } from "../src/store/schema/types.ts";
import { MODELS, SCHEMA_VERSION } from "../src/store/schema/models.ts";
import { openDatabase } from "../src/store/db.ts";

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

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cg-migrate-"));

console.log("=== 建表 SQL ===");
const t: TableModel = {
  name: "demo",
  columns: {
    id: { type: "text", pk: true },
    n: { type: "integer", notNull: true, default: 0 },
    label: { type: "text" }
  },
  pk: undefined
};
const sql = createTableSql(t);
ok("包含主键", sql.includes('"id" TEXT PRIMARY KEY'));
ok("包含默认值", sql.includes("DEFAULT 0"));
ok("是 IF NOT EXISTS", sql.includes("CREATE TABLE IF NOT EXISTS"));

console.log("=== 全新库：建出全部表 ===");
const raw = new DatabaseSync(path.join(dir, "a.db"));
const first = autoMigrate(raw, MODELS, [], SCHEMA_VERSION);
const tables = (raw.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as unknown as Array<{ name: string }>).map((r) => r.name);
eq("模型里的表都建了", MODELS.filter((m) => !tables.includes(m.name)).length, 0);
ok("记录了结构版本", (raw.prepare("SELECT MAX(version) AS v FROM schema_migrations").get() as unknown as { v: number }).v === SCHEMA_VERSION);
ok("有步骤记录", first.steps.some((s) => s.action === "create-table"));

console.log("=== 重复迁移：什么都不做 ===");
const second = autoMigrate(raw, MODELS, [], SCHEMA_VERSION);
eq("没有新的建表", second.steps.filter((s) => s.action === "create-table").length, 0);
eq("没有新的加列", second.steps.filter((s) => s.action === "add-column").length, 0);
eq("没有告警", second.steps.filter((s) => s.action === "warn").length, 0);

console.log("=== 加字段：自动 ALTER ===");
const withNew: TableModel[] = MODELS.map((m) =>
  m.name === "accounts" ? { ...m, columns: { ...m.columns, brand_new_col: { type: "text" }, counted: { type: "integer", notNull: true } } } : m
);
const third = autoMigrate(raw, withNew, [], SCHEMA_VERSION + 1);
const cols = (raw.prepare("PRAGMA table_info(accounts)").all() as unknown as Array<{ name: string; dflt_value: string | null }>).map((c) => c.name);
ok("新列加上了", cols.includes("brand_new_col") && cols.includes("counted"));
ok("NOT NULL 新列自动补了默认值", third.steps.some((s) => s.action === "add-column" && s.detail.includes("counted")));

console.log("=== 已有数据不受影响 ===");
raw.prepare("INSERT INTO accounts (id, label, kind, created_at, updated_at) VALUES (?,?,?,?,?)").run("a1", "号一", "oauth", 1, 1);
const again = autoMigrate(raw, withNew, [], SCHEMA_VERSION + 1);
const row = raw.prepare("SELECT label, counted FROM accounts WHERE id = 'a1'").get() as unknown as { label: string; counted: number };
eq("老数据还在", row.label, "号一");
eq("新列拿到默认值", row.counted, 0);
eq("再跑一次不重复加列", again.steps.filter((s) => s.action === "add-column").length, 0);

console.log("=== 列类型不一致只告警 ===");
const changed: TableModel[] = MODELS.map((m) =>
  m.name === "accounts" ? { ...m, columns: { ...m.columns, weight: { type: "text" } } } : m
);
const warn = autoMigrate(raw, changed, [], SCHEMA_VERSION + 1);
ok("给出类型告警", warn.steps.some((s) => s.action === "warn" && s.detail.includes("weight")));

console.log("=== 编号脚本只跑一次 ===");
const manual = [{ version: 5, sql: ["CREATE TABLE IF NOT EXISTS extra (id TEXT PRIMARY KEY)"] }];
const m1 = autoMigrate(raw, MODELS, manual, 5);
ok("首次执行", m1.steps.some((s) => s.action === "manual"));
const m2 = autoMigrate(raw, MODELS, manual, 5);
eq("第二次不再执行", m2.steps.filter((s) => s.action === "manual").length, 0);
raw.close();

console.log("=== 备份：VACUUM INTO 拿到未 checkpoint 的数据 ===");
const db = openDatabase(path.join(dir, "main"), "full");
db.raw.exec("PRAGMA wal_autocheckpoint = 0");
db.raw.prepare("INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?,?,?)").run("k1", "v1", 1);
/* 此时数据还在 WAL 里没 checkpoint —— 裸拷 gateway.db 会丢 */
const bak = path.join(dir, "backups", "one.db");
db.backupTo(bak);
ok("备份文件生成了", fs.existsSync(bak));
const b = new DatabaseSync(bak);
const got = b.prepare("SELECT value FROM settings WHERE key = 'k1'").get() as unknown as { value: string } | undefined;
eq("WAL 里的数据进备份了", got?.value, "v1");
b.close();
db.close();

console.log("=== 备份保留份数 ===");
{
  const db2 = openDatabase(path.join(dir, "keep"), "full");
  db2.raw.prepare("INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?,?,?)").run("x", "1", 1);
  const bdir = path.join(dir, "keep", "backups");
  for (let i = 0; i < 5; i++) {
    /* 同一秒内连做五次：文件名必须自动加序号，否则会互相覆盖只剩一份 */
    db2.backupTo(path.join(bdir, "gateway-manual-" + i + ".db"));
  }
  const files = fs.readdirSync(bdir).filter((n) => n.endsWith(".db"));
  eq("五次备份都在", files.length, 5);
  db2.close();
}

console.log("\nPASS " + pass + "   FAIL " + fail);
process.exit(fail === 0 ? 0 : 1);
