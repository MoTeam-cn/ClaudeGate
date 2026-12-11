/**
 * 查询构建器。
 *
 * 重点不是「能不能查出来」，而是几条会静默出错的约束：
 * 列名写错要立刻抛、insert 不认识的字段不能悄悄丢、没 where 的 update 不能执行、
 * 以及构建器必须不可变（复用实例时条件不能互相污染）。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { openDatabase } from "#core/store/db";
import { dbTable, dbTableOf, gt, inList, isNull, like, ne } from "#core/store/orm/index";
import { autoMigrate } from "#core/store/schema/types";
import { MODELS } from "#core/store/schema/models";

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

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cg-orm-"));
const db = openDatabase(path.join(dir, "t"), "full");

interface Acc extends Record<string, unknown> {
  id: string;
  label: string;
  status: string;
  weight: number;
  error_count: number;
  cooldown_until: number | null;
  created_at: number;
}

const accs = dbTable<Acc>(db, "accounts");
const seed = (): void => {
  accs.where({}).all().remove();
  accs.insert({ id: "a1", kind: "oauth", label: "主力号", status: "active", weight: 3, error_count: 0, cooldown_until: null, created_at: 100, updated_at: 100 });
  accs.insert({ id: "a2", kind: "oauth", label: "备用号", status: "active", weight: 1, error_count: 2, cooldown_until: 999, created_at: 200, updated_at: 200 });
  accs.insert({ id: "a3", kind: "console", label: "停用号", status: "disabled", weight: 1, error_count: 0, cooldown_until: null, created_at: 300, updated_at: 300 });
};
seed();

console.log("=== 基本查询 ===");
eq("find 全部", accs.find().length, 3);
eq("where 等值", accs.where({ status: "active" }).find().length, 2);
eq("first", accs.where({ id: "a2" }).first()?.label, "备用号");
eq("first 没有时返回 null", accs.where({ id: "nope" }).first(), null);
eq("count", accs.where({ status: "active" }).count(), 2);
eq("orderBy", accs.orderBy("created_at", "desc").first()?.id, "a3");
eq("limit + offset", accs.orderBy("created_at").limit(1).offset(1).first()?.id, "a2");

console.log("=== 操作符 ===");
eq("gt", accs.where({ weight: gt(2) }).find().length, 1);
eq("ne", accs.where({ status: ne("active") }).find().length, 1);
eq("like", accs.where({ label: like("%备用%") }).find().length, 1);
eq("isNull", accs.where({ cooldown_until: isNull() }).find().length, 2);
eq("inList", accs.where({ id: inList(["a1", "a3"]) }).find().length, 2);
eq("数组字面量等价于 IN", accs.where({ id: ["a1", "a3"] }).find().length, 2);
eq("null 自动转 IS NULL", accs.where({ cooldown_until: null }).find().length, 2);
eq("空数组永远不成立", accs.where({ id: [] }).find().length, 0);

console.log("=== and / or ===");
eq("连续 where 是 AND", accs.where({ status: "active" }).where({ weight: gt(1) }).find().length, 1);
eq("orWhere 是 OR", accs.where({ id: "a1" }).orWhere({ id: "a3" }).find().length, 2);

console.log("=== 写入 ===");
eq("insert 返回写入的列", accs.insert({ id: "a4", kind: "oauth", label: "新号", status: "active", created_at: 400, updated_at: 400 }).length, 6);
eq("update 返回影响行数", accs.where({ id: "a4" }).update({ status: "disabled" }), 1);
eq("update 生效", accs.where({ id: "a4" }).first()?.status, "disabled");
eq("remove", accs.where({ id: "a4" }).remove(), 1);
eq("remove 生效", accs.where({ id: "a4" }).first(), null);

console.log("=== 安全约束 ===");
let threw = "";
try {
  accs.where({ nope: 1 } as never).find();
} catch (e) {
  threw = e instanceof Error ? e.message : String(e);
}
ok("列名写错立刻抛", threw.includes("没有列 nope"), threw);

threw = "";
try {
  accs.update({ status: "x" });
} catch (e) {
  threw = e instanceof Error ? e.message : String(e);
}
ok("没有 where 的 update 被拦", threw.includes("没有 where 条件"), threw);

threw = "";
try {
  accs.remove();
} catch (e) {
  threw = e instanceof Error ? e.message : String(e);
}
ok("没有 where 的 remove 被拦", threw.includes("没有 where 条件"), threw);

eq("显式 .all() 才允许全表 update", accs.where({ status: "disabled" }).all().update({ weight: 9 }) >= 0, true);

console.log("=== 原子自增 ===");
{
  const before = accs.where({ id: "a1" }).first()!.error_count as number;
  accs.where({ id: "a1" }).increment({ error_count: 3 });
  eq("increment 生效", accs.where({ id: "a1" }).first()!.error_count, before + 3);
  let threw2 = "";
  try {
    accs.increment({ error_count: 1 });
  } catch (e) {
    threw2 = e instanceof Error ? e.message : String(e);
  }
  ok("没有 where 的 increment 被拦", threw2.includes("没有 where 条件"), threw2);
}

console.log("=== 不可变 ===");
seed();
const base = accs.where({ status: "active" });
const narrowed = base.where({ id: "a1" });
eq("派生的收窄了", narrowed.find().length, 1);
eq("原实例不受影响", base.find().length, 2);

console.log("=== toSql 调试 ===");
const sql = accs.where({ status: "active" }).orderBy("created_at", "desc").limit(5).toSql();
ok("SQL 里有 WHERE", sql.sql.includes("WHERE") && sql.sql.includes("ORDER BY") && sql.sql.includes("LIMIT 5"));
eq("参数被绑定", sql.params.length, 1);

console.log("=== 自定义模型 ===");
const tmpModel = { name: "tmp_thing", columns: { id: { type: "text" as const, pk: true }, n: { type: "integer" as const } } };
/* 自定义模型的表得自己建 —— dbTableOf 只管查询，建表是 autoMigrate 的事 */
autoMigrate(db.raw, [...MODELS, tmpModel]);
const custom = dbTableOf<Record<string, unknown> & { id: string }>(db, tmpModel);
custom.insert({ id: "x", n: 1 });
eq("临时模型能用", custom.where({ n: gt(0) }).count(), 1);

db.close();

/* --- where / orWhere 混用：OR 组必须带括号 ---
   SQL 里 AND 优先级高于 OR，拼错就会得到完全不同的结果集 */
{
  const T = dbTable<{ id: string; status: string; kind: string }>(db, "accounts");
  const sql = T.where({ status: "active" }).orWhere({ status: "error" }).orWhere({ kind: "apikey" }).toSql().sql;
  ok("OR 组要带括号", sql.includes('WHERE ("status" = ? OR "status" = ? OR "kind" = ?)'));
  const sql2 = T.where({ status: "active" }).where({ kind: "oauth" }).toSql().sql;
  ok("AND 连写不加括号", sql2.includes('WHERE "status" = ? AND "kind" = ?'));
}

console.log("\nPASS " + pass + "   FAIL " + fail);
process.exit(fail === 0 ? 0 : 1);
