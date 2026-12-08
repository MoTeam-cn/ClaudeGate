import type { DatabaseSync } from "node:sqlite";

/**
 * 声明式表结构 + 自动迁移。
 *
 * 之前的做法是 SCHEMA 里手写一堆 CREATE TABLE 字符串，改表再加一条
 * 「[表, 列, 声明]」到 ADDITIONS 里手工 ALTER —— 两个地方描述同一件事，
 * 时间一长必然对不上（而且没有版本号，回滚无从下手）。
 *
 * 这里改成 GORM AutoMigrate 那套思路：**只声明一次模型**，启动时对比
 * 真实表结构，缺什么补什么：
 *
 *   表不存在 → CREATE TABLE
 *   缺列     → ALTER TABLE ADD COLUMN
 *   缺索引   → CREATE INDEX
 *   列类型变了 → 不自动改（SQLite 有类型亲和性，重建表的风险远大于收益），只告警
 *   多余列   → 不删（删列会丢数据，GORM 默认也不删）
 *
 * 破坏性变更（改名、改约束、拆表）走 MANUAL_MIGRATIONS 里的编号脚本，
 * 按版本号顺序执行，执行过的记在 schema_migrations 里，不会重复跑。
 */
export type ColType = "text" | "integer" | "real" | "blob";

export interface Column {
  type: ColType;
  /** 单列主键 */
  pk?: boolean;
  /** INTEGER PRIMARY KEY AUTOINCREMENT */
  autoincrement?: boolean;
  notNull?: boolean;
  /** 默认值；字符串要写成 SQL 字面量（如 "'active'"） */
  default?: string | number | null;
  /** 单列唯一：用唯一索引实现（ALTER TABLE 加不了 UNIQUE 约束） */
  unique?: boolean;
}

export interface IndexDef {
  name: string;
  columns: string[];
  unique?: boolean;
}

export interface TableModel {
  name: string;
  columns: Record<string, Column>;
  /** 复合主键（如 api_key_usage 的 (key_id, day)） */
  pk?: string[];
  indexes?: IndexDef[];
}

export interface MigrationStep {
  action: "create-table" | "add-column" | "create-index" | "manual" | "warn";
  detail: string;
}

/** 反引号是给 SQL 用的名字保护，防关键字撞车 */
function q(name: string): string {
  return '"' + name.replace(/"/g, '""') + '"';
}

function colDef(name: string, c: Column): string {
  if (c.pk && c.autoincrement) return q(name) + " INTEGER PRIMARY KEY AUTOINCREMENT";
  let out = q(name) + " " + c.type.toUpperCase();
  if (c.pk) out += " PRIMARY KEY";
  if (c.notNull) out += " NOT NULL";
  if (c.default !== undefined && c.default !== null) out += " DEFAULT " + c.default;
  return out;
}

export function createTableSql(t: TableModel): string {
  const parts = Object.entries(t.columns).map(([n, c]) => "  " + colDef(n, c));
  if (t.pk && t.pk.length) parts.push("  PRIMARY KEY (" + t.pk.map(q).join(", ") + ")");
  return "CREATE TABLE IF NOT EXISTS " + q(t.name) + " (\n" + parts.join(",\n") + "\n)";
}

interface PragmaCol {
  name: string;
  type: string;
  notnull: number;
  dflt_value: string | null;
  pk: number;
}

/**
 * 给「要新加的 NOT NULL 列」补一个默认值。
 * SQLite 的 ALTER TABLE ADD COLUMN 不允许 NOT NULL 又没默认值 —— 表里已有行时没法填。
 */
function defaultFor(c: Column): string | number {
  if (c.default !== undefined && c.default !== null) return c.default;
  if (c.type === "integer" || c.type === "real") return 0;
  if (c.type === "blob") return "x''";
  return "''";
}

export function autoMigrate(
  raw: DatabaseSync,
  models: TableModel[],
  manual: Array<{ version: number; sql: string[] }> = [],
  targetVersion = 0
): { steps: MigrationStep[]; version: number } {
  const steps: MigrationStep[] = [];

  raw.exec(
    "CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL, steps TEXT)"
  );

  const appliedRow = raw.prepare("SELECT MAX(version) AS v FROM schema_migrations").get() as unknown as { v: number | null };
  const applied = appliedRow?.v ?? 0;

  /* 1) 声明式：建表 / 加列 / 加索引 */
  for (const t of models) {
    const exists = raw
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get(t.name) as unknown as { name: string } | undefined;

    if (!exists) {
      raw.exec(createTableSql(t));
      steps.push({ action: "create-table", detail: t.name });
    } else {
      const cols = new Map(
        (raw.prepare("PRAGMA table_info(" + q(t.name) + ")").all() as unknown as PragmaCol[]).map((c) => [c.name, c])
      );

      for (const [name, c] of Object.entries(t.columns)) {
        const have = cols.get(name);
        if (!have) {
          const def: Column = { ...c };
          if (def.notNull && def.default === undefined) def.default = defaultFor(c);
          try {
            raw.exec("ALTER TABLE " + q(t.name) + " ADD COLUMN " + colDef(name, def));
            steps.push({ action: "add-column", detail: t.name + "." + name });
          } catch (e) {
            steps.push({
              action: "warn",
              detail: "加列失败 " + t.name + "." + name + "：" + (e instanceof Error ? e.message : String(e))
            });
          }
          continue;
        }
        /* 类型不同只告警：SQLite 是动态类型，重建表的风险大于收益 */
        const want = c.type.toUpperCase();
        if (have.type && have.type.toUpperCase() !== want && want !== "") {
          steps.push({ action: "warn", detail: "列类型不一致 " + t.name + "." + name + "：" + have.type + " → " + want });
        }
      }

      /* 模型里没声明的旧列不删，但要说一声 —— 沉默会让下次改表的人以为它还是活的 */
      for (const name of cols.keys()) {
        if (!(name in t.columns)) steps.push({ action: "warn", detail: "多余列（保留不动）" + t.name + "." + name });
      }
    }

    /* 索引：唯一列用唯一索引兜住，ADD COLUMN 加不了 UNIQUE 约束 */
    const wanted: IndexDef[] = [
      ...Object.entries(t.columns)
        .filter(([, c]) => c.unique)
        .map(([n]) => ({ name: "uq_" + t.name + "_" + n, columns: [n], unique: true })),
      ...(t.indexes ?? [])
    ];
    for (const ix of wanted) {
      try {
        raw.exec(
          "CREATE " +
            (ix.unique ? "UNIQUE " : "") +
            "INDEX IF NOT EXISTS " +
            q(ix.name) +
            " ON " +
            q(t.name) +
            " (" +
            ix.columns.map(q).join(", ") +
            ")"
        );
        steps.push({ action: "create-index", detail: ix.name });
      } catch (e) {
        steps.push({ action: "warn", detail: "建索引失败 " + ix.name + "：" + (e instanceof Error ? e.message : String(e)) });
      }
    }
  }

  /* 2) 编号脚本：破坏性变更的唯一入口，按版本顺序、只跑一次 */
  for (const m of [...manual].sort((a, b) => a.version - b.version)) {
    if (m.version <= applied) continue;
    for (const sql of m.sql) {
      raw.exec(sql);
      steps.push({ action: "manual", detail: "v" + m.version + "：" + sql.slice(0, 80) });
    }
    raw
      .prepare("INSERT INTO schema_migrations (version, applied_at, steps) VALUES (?,?,?)")
      .run(m.version, Date.now(), JSON.stringify(m.sql.map((s) => s.slice(0, 200))));
  }

  const version = Math.max(applied, ...(manual.map((m) => m.version) as number[]), 0);
  if (version > applied) targetVersion = Math.max(targetVersion, version);

  /* 3) 记录本次结构版本（同版本重复启动只更新一次时间） */
  const cur = raw.prepare("SELECT MAX(version) AS v FROM schema_migrations").get() as unknown as { v: number | null };
  const now = cur?.v ?? 0;
  const want = Math.max(now, targetVersion);
  if (want > 0 && want !== now) {
    raw
      .prepare("INSERT OR REPLACE INTO schema_migrations (version, applied_at, steps) VALUES (?,?,?)")
      .run(want, Date.now(), JSON.stringify(steps.filter((s) => s.action !== "create-index").slice(0, 40)));
  }

  return { steps, version: Math.max(want, now) };
}
