/**
 * 两条项目红线，用脚本兜住，别靠自觉。
 *
 * 1. **业务代码不许手写 SQL** —— 一律走 store/orm 的链式 builder。
 *    手写 SQL 的代价不是难看，是列名写错要等运行到那行才知道，
 *    而且加一个字段要同时改 SQL 字符串和参数数组，漏一次就是错位取值。
 * 2. **不许用 ../../ 这种跨层相对导入** —— 一律走 #core/* 或者包内单层 ../。
 *    深相对路径在重构挪文件时全断，报错还很难看懂。
 *
 * 白名单只有三类，都是「不写 SQL 就做不了事」的地方：
 *   - store/orm/**           ORM 自身的实现
 *   - store/schema/types.ts  建表/加列的 DDL
 *   - admin/db.ts            PRAGMA 与动态表名
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "..");

const SCAN_DIRS = ["packages/core/src", "apps/api/src"];
const SKIP_DIRS = new Set(["node_modules", "dist", "build", ".tmp"]);

const SQL_ALLOW = new Map([
  ["packages/core/src/store/orm/builder.ts", "ORM 自身实现"],
  ["packages/core/src/store/orm/types.ts", "ORM 类型与编译产物"],
  ["packages/core/src/store/schema/types.ts", "建表/加列/建索引的 DDL"],
  ["packages/core/src/admin/db.ts", "PRAGMA table_info、动态表名、只读控制台"]
]);

function walk(dir, out) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(ts|mjs|js)$/.test(e.name)) out.push(p);
  }
  return out;
}

const problems = [];

for (const dir of SCAN_DIRS) {
  for (const file of walk(path.join(repo, dir), [])) {
    const rel = path.relative(repo, file).replace(/\\/g, "/");
    const lines = fs.readFileSync(file, "utf8").split("\n");
    const sqlOk = SQL_ALLOW.get(rel);

    lines.forEach((line, i) => {
      const trimmed = line.trim();
      if (trimmed.startsWith("*") || trimmed.startsWith("//") || trimmed.startsWith("/*")) return;
      if (!sqlOk && /\.prepare\s*\(/.test(line)) {
        problems.push(rel + ":" + (i + 1) + "  手写 SQL —— 改用 dbTable(...) 链式调用");
      }
      if (/from\s+["'][^"']*\.\.\/\.\.\//.test(line)) {
        problems.push(rel + ":" + (i + 1) + "  跨层相对导入 —— 改用 #core/*");
      }
    });
  }
}

if (problems.length) {
  console.error("发现 " + problems.length + " 处违反红线：");
  for (const p of problems) console.error("  " + p);
  process.exit(1);
}

console.log("红线检查通过：业务代码 0 处手写 SQL，0 处跨层相对导入");
for (const [f, why] of SQL_ALLOW) console.log("  白名单 " + f + "（" + why + "）");
