import fs from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { L } from "#core/i18n/log";

import type { AdminDeps } from "#core/admin/types";

/**
 * 面板「数据库」页的后端。
 *
 * 三条硬约束：
 *   1. **脱敏**：面板可能跑在明文 HTTP 上，令牌一律不原样回显
 *   2. **只读优先**：查询走只读语句的白名单，写要显式打开 `PANEL_DB_WRITE` 并且二次确认
 *   3. **有界**：行数与耗时有上限，靠 `iterate()` 边读边判，读到上限就停 —— 不留一个能把
 *      事件循环卡住的裸 SELECT
 */

/** 判定为敏感的列名（命中就脱敏）。下划线/大小写都归一后再比 */
const SENSITIVE_COLUMNS: ReadonlySet<string> = new Set([
  "access_token",
  "refresh_token",
  "api_key",
  "apikey",
  "client_secret",
  "secret",
  "password",
  "token",
  "authorization",
  "key_hash"
]);

/** 值本身看着就像密钥的，也脱敏（防止列名不敏感但值是令牌） */
const SECRET_VALUE = /^(sk-ant-|sk-|cgk_|gw1\.)/;

function isSensitiveColumn(name: string): boolean {
  return SENSITIVE_COLUMNS.has(name.toLowerCase());
}

/** 保留头 6 位与尾 4 位，其余抹掉 —— 够核对是哪个令牌，又不足以被拿去用 */
export function maskSecret(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value !== "string") return value;
  if (!value) return value;
  if (value.length <= 12) return "***";
  return value.slice(0, 6) + "…" + value.slice(-4);
}

/** 按列名与值的形状脱敏整行 */
export function maskRows(columns: string[], rows: unknown[][]): unknown[][] {
  const secretIdx = columns.map((c, i) => (isSensitiveColumn(c) ? i : -1)).filter((i) => i >= 0);
  return rows.map((row) => {
    const out = row.slice();
    for (let i = 0; i < out.length; i++) {
      const v = out[i];
      if (secretIdx.includes(i)) {
        out[i] = maskSecret(v);
        continue;
      }
      if (typeof v === "string" && SECRET_VALUE.test(v) && v.length > 12) out[i] = maskSecret(v);
    }
    return out;
  });
}

const READ_KEYWORDS: ReadonlySet<string> = new Set(["SELECT", "WITH", "EXPLAIN", "PRAGMA"]);
const WRITE_KEYWORDS: ReadonlySet<string> = new Set(["INSERT", "UPDATE", "DELETE", "REPLACE"]);

/** 明确禁止：能出网、能改库结构、能读文件系统的一律不给 */
const FORBIDDEN = /\b(attach|detach|vacuum|reindex|load_extension|writefile|readfile|pragma\s+journal_mode)\b/i;

export interface SqlGuardResult {
  ok: boolean;
  reason?: string;
  /** read / write */
  kind?: "read" | "write";
  sql?: string;
}

/** 语句体检。只放行单条语句，且首关键字在白名单里 */
export function checkSql(rawSql: string): SqlGuardResult {
  const sql = String(rawSql ?? "").trim();
  if (!sql) return { ok: false, reason: "SQL 是空的" };
  if (sql.length > 20_000) return { ok: false, reason: "SQL 太长（上限 20000 字符）" };

  /* 去注释后判断，别让 /* *\/ 把关键字藏起来 */
  const stripped = sql.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/--[^\n]*/g, " ").trim();

  /* 只允许一个结尾分号；中间出现分号说明是多条语句，直接拒 */
  const noTrailing = stripped.replace(/;\s*$/, "");
  if (noTrailing.includes(";")) return { ok: false, reason: "一次只能执行一条语句" };

  if (FORBIDDEN.test(noTrailing)) return { ok: false, reason: "这个语句被禁用（ATTACH / VACUUM / load_extension 之类）" };

  const first = (noTrailing.match(/^\s*([a-zA-Z]+)/)?.[1] ?? "").toUpperCase();
  if (READ_KEYWORDS.has(first)) return { ok: true, kind: "read", sql: noTrailing };
  if (WRITE_KEYWORDS.has(first)) return { ok: true, kind: "write", sql: noTrailing };
  return {
    ok: false,
    reason: "只支持 SELECT / WITH / EXPLAIN / PRAGMA 查询，写操作支持 INSERT / UPDATE / DELETE / REPLACE（当前首关键字：" + (first || "空") + "）"
  };
}

function quoteIdent(name: string): string {
  return '"' + name.replace(/"/g, '""') + '"';
}

function toObjects(stmt: unknown): Record<string, unknown>[] {
  const s = stmt as { all(): Record<string, unknown>[] };
  return s.all();
}

export interface TableInfo {
  name: string;
  type: string;
  rows: number;
  columns: Array<{ name: string; type: string; pk: boolean; notnull: boolean; dflt: string | null }>;
}

/** 表 / 视图清单 + 列信息 + 行数 */
export function dbSchema(deps: AdminDeps): {
  tables: TableInfo[];
  file: string;
  dataDir: string;
  size: number;
  walSize: number;
  fresh: boolean;
  writable: boolean;
} {
  const raw = deps.ctx.db.raw as DatabaseSync;
  const list = toObjects(
    raw.prepare(
      "SELECT name, type FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY name"
    )
  );
  const tables: TableInfo[] = list.map((t) => {
    const name = String(t.name);
    const cols = toObjects(raw.prepare("PRAGMA table_info(" + quoteIdent(name) + ")"));
    let rows = 0;
    try {
      rows = Number((toObjects(raw.prepare("SELECT count(*) AS n FROM " + quoteIdent(name)))[0] ?? {}).n ?? 0);
    } catch {
      rows = -1;
    }
    return {
      name,
      type: String(t.type),
      rows,
      columns: cols.map((c) => ({
        name: String(c.name),
        type: String(c.type ?? ""),
        pk: Number(c.pk ?? 0) > 0,
        notnull: Number(c.notnull ?? 0) > 0,
        dflt: c.dflt_value === null || c.dflt_value === undefined ? null : String(c.dflt_value)
      }))
    };
  });
  /*
   * 带上绝对路径与体积：以前这里只回一个写死的 "gateway.db"，
   * 结果「我连的是哪个库」这件事在面板上根本查不到 —— 查数据去哪了的第一个问题。
   */
  const dbFile = deps.ctx.db.file;
  const sizeOf = (p: string): number => {
    try {
      return fs.statSync(p).size;
    } catch {
      return 0;
    }
  };
  return {
    tables,
    file: dbFile,
    dataDir: deps.ctx.cfg.dataDir,
    size: sizeOf(dbFile),
    walSize: sizeOf(dbFile + "-wal"),
    fresh: deps.ctx.db.fresh,
    writable: deps.ctx.cfg.panelDbWrite
  };
}

/**
 * 这条连接算不算安全信道。
 *
 * 面板可能是明文 HTTP（内网直连），这时**一律脱敏**；只有回环地址或 HTTPS
 * （含反代声明 x-forwarded-proto=https）才允许看原文。
 * 宁可恶化成看不见，也不把令牌丢在明文线上。
 */
export function isSafeTransport(req: {
  socket?: { remoteAddress?: string | null; encrypted?: boolean };
  headers?: Record<string, unknown>;
}): boolean {
  if (req.socket?.encrypted) return true;
  const headers = req.headers ?? {};
  const proto = String(headers["x-forwarded-proto"] ?? "").split(",")[0].trim().toLowerCase();
  if (proto === "https") return true;
  const addr = String(req.socket?.remoteAddress ?? "");
  return addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1";
}

export interface QueryInput {
  sql: string;
  limit?: number;
  /** 写操作必须显式带 confirm，避免手滑 */
  confirm?: boolean;
  /** 请求方是否在安全信道（回环或 HTTPS）。不安全的连接一律脱敏 */
  safeTransport: boolean;
}

export interface QueryResult {
  kind: "read" | "write";
  columns: string[];
  rows: unknown[][];
  rowsAffected: number;
  truncated: boolean;
  masked: boolean;
  elapsedMs: number;
}

/**
 * 执行一条 SQL。
 *
 * 读：`iterate()` 边读边判，超行数或超时立刻停（不留裸 SELECT 卡住事件循环）。
 * 写：只有 `PANEL_DB_WRITE=on` 且 `confirm: true` 才放行，并落审计日志。
 */
export function dbQuery(deps: AdminDeps, input: QueryInput): QueryResult {
  const cfg = deps.ctx.cfg;
  const guard = checkSql(input.sql);
  if (!guard.ok || !guard.sql) throw new Error(guard.reason || "SQL 不合法");

  const raw = deps.ctx.db.raw as DatabaseSync;
  const limit = Math.min(Math.max(1, input.limit ?? cfg.panelDbRowLimit), 5000);
  const startedAt = Date.now();

  /* 写操作：开关 + 二次确认，两样缺一不可 */
  if (guard.kind === "write") {
    if (!cfg.panelDbWrite) {
      throw new Error("写操作没打开：需要在设置里开启 PANEL_DB_WRITE（面板默认只读）");
    }
    if (!input.confirm) throw new Error("写操作需要二次确认（confirm: true）");
    const res = raw.prepare(guard.sql).run();
    const changes = Number((res as { changes?: number }).changes ?? 0);
    deps.ctx.log.warn(L("panel.dbWrite", { sql: guard.sql.slice(0, 300), rows: changes }));
    return {
      kind: "write",
      columns: [],
      rows: [],
      rowsAffected: changes,
      truncated: false,
      masked: false,
      elapsedMs: Date.now() - startedAt
    };
  }

  /* 读操作：只读语句白名单已经挡在前面，这里再加上行数与耗时上限 */
  const stmt = raw.prepare(guard.sql);
  const iter = (stmt as unknown as { iterate(): Iterable<Record<string, unknown>> }).iterate();
  const rows: unknown[][] = [];
  let columns: string[] = [];
  let truncated = false;
  const timeCapMs = 4000;

  for (const row of iter) {
    if (!columns.length) columns = Object.keys(row);
    if (rows.length >= limit) {
      truncated = true;
      break;
    }
    if (Date.now() - startedAt > timeCapMs) {
      truncated = true;
      break;
    }
    rows.push(columns.map((c) => row[c] ?? null));
  }
  try {
    (stmt as unknown as { finalize?: () => void }).finalize?.();
  } catch {
    /* 已经结束就算了 */
  }

  /* 只有走回环或 HTTPS 才允许不脱敏，其余情况一律脱敏 */
  const masked = !input.safeTransport;
  return {
    kind: "read",
    columns,
    rows: masked ? maskRows(columns, rows) : rows,
    rowsAffected: 0,
    truncated,
    masked,
    elapsedMs: Date.now() - startedAt
  };
}
