import type { DatabaseSync } from "node:sqlite";

import { bind } from "../db.ts";
import { assertColumn, quote, type CompiledQuery, type Op, type RawSource, type SqlValue, type TableMeta, type WhereInput, type WhereValue } from "./types.ts";

/**
 * 链式查询构建器。
 *
 * 用法：
 *   const t = table<AccountRow>(db, "accounts");
 *   t.where({ status: "active" }).orderBy("created_at", "desc").limit(50).find();
 *   t.where({ id }).first();
 *   t.where({ error_count: gt(0) }).count();
 *   t.insert(row);
 *   t.where({ id }).update({ status: "disabled" });
 *
 * 三条刻意的约束：
 *  1. 列名必须存在于模型 —— 写错立刻抛，不等那条 SQL 跑到线上
 *  2. insert / update 只认模型里的列 —— 多传的字段被忽略并告警，不会静默写进库
 *  3. **不带 where 的 update / remove 直接抛** —— 防止手滑全表更新
 */
export interface QueryBuilder<T extends Record<string, unknown>> {
  where(cond: WhereInput<T>): QueryBuilder<T>;
  orWhere(cond: WhereInput<T>): QueryBuilder<T>;
  orderBy(col: keyof T & string, dir?: "asc" | "desc"): QueryBuilder<T>;
  limit(n: number): QueryBuilder<T>;
  offset(n: number): QueryBuilder<T>;
  /** 明确表示「就是要全表」—— 没有它 update/remove 会被拦 */
  all(): QueryBuilder<T>;

  find(): T[];
  first(): T | null;
  count(): number;
  /** 调试用：看最终 SQL 与参数 */
  toSql(): CompiledQuery;

  /** 插一行；返回实际写入的列 */
  insert(row: Partial<T>): string[];
  insertMany(rows: Array<Partial<T>>): number;
  /** 返回受影响行数 */
  update(patch: Partial<T>): number;
  /**
   * 原子自增/自减（`SET n = n + ?`）。
   * 计数器不能用「读出来 +1 再写回」——并发下会丢数。
   */
  increment(deltas: Partial<Record<keyof T & string, number>>): number;
  remove(): number;
}

interface Cond {
  sql: string;
  params: SqlValue[];
  joiner: "AND" | "OR";
}

function compileCond(meta: TableMeta, cond: WhereInput<Record<string, unknown>>): { sql: string; params: SqlValue[] } {
  const parts: string[] = [];
  const params: SqlValue[] = [];

  for (const [key, value] of Object.entries(cond ?? {})) {
    if (key === "raw") {
      const raw = value as [string, ...SqlValue[]];
      parts.push("(" + raw[0] + ")");
      params.push(...raw.slice(1));
      continue;
    }
    assertColumn(meta, key);
    const col = quote(key);

    if (value === null) {
      parts.push(col + " IS NULL");
      continue;
    }
    if (Array.isArray(value)) {
      if (!value.length) {
        /* 空数组没有语义替身：直接不成立比「忽略这个条件」安全 */
        parts.push("1 = 0");
        continue;
      }
      parts.push(col + " IN (" + value.map(() => "?").join(", ") + ")");
      params.push(...(value as SqlValue[]));
      continue;
    }
    if (typeof value === "object" && value !== null && "__op" in (value as Op)) {
      const op = value as Op;
      switch (op.__op) {
        case "isNull":
          parts.push(col + " IS NULL");
          break;
        case "notNull":
          parts.push(col + " IS NOT NULL");
          break;
        case "in":
        case "notIn": {
          const list = (op.value as SqlValue[]) ?? [];
          if (!list.length) {
            parts.push(op.__op === "in" ? "1 = 0" : "1 = 1");
            break;
          }
          parts.push(col + (op.__op === "in" ? " IN (" : " NOT IN (") + list.map(() => "?").join(", ") + ")");
          params.push(...list);
          break;
        }
        case "like":
          parts.push(col + " LIKE ?");
          params.push(String(op.value));
          break;
        case "notLike":
          parts.push(col + " NOT LIKE ?");
          params.push(String(op.value));
          break;
        default: {
          const symbol = { gt: ">", gte: ">=", lt: "<", lte: "<=", ne: "!=" }[op.__op];
          parts.push(col + " " + symbol + " ?");
          params.push(op.value as SqlValue);
        }
      }
      continue;
    }
    parts.push(col + " = ?");
    params.push(value as SqlValue);
  }

  return { sql: parts.length ? parts.join(" AND ") : "", params };
}

interface State {
  conds: Cond[];
  order: string[];
  limit: number | null;
  offset: number | null;
  allowAll: boolean;
}

/**
 * 构建器是**不可变**的：每个链式方法都返回新实例。
 *
 * 这不是洁癖 —— 可变版本会这样翻车：同一个 repo 里
 *   events.where({ id }).update(...)   之后
 *   events.where({ rule_id: x }).find()  会带上上一条的 id 条件
 * 而且报错时完全看不出原因（SQL 里多了一个凭空出现的 AND）。
 */
export function table<T extends Record<string, unknown>>(
  src: RawSource,
  meta: TableMeta,
  state: State = { conds: [], order: [], limit: null, offset: null, allowAll: false }
): QueryBuilder<T> {
  const raw: DatabaseSync = src.raw;
  const conds = state.conds;
  const order = state.order;
  const limitN = state.limit;
  const offsetN = state.offset;
  const allowAll = state.allowAll;
  const next = (patch: Partial<State>): QueryBuilder<T> =>
    table<T>(src, meta, { ...state, ...patch });

  const q: QueryBuilder<T> = {
    where(cond) {
      const c = compileCond(meta, cond as WhereInput<Record<string, unknown>>);
      if (!c.sql) return q;
      return next({ conds: [...conds, { ...c, joiner: "AND" }] });
    },
    orWhere(cond) {
      const c = compileCond(meta, cond as WhereInput<Record<string, unknown>>);
      if (!c.sql) return q;
      return next({ conds: [...conds, { ...c, joiner: "OR" }] });
    },
    orderBy(col, dir = "asc") {
      assertColumn(meta, col);
      return next({ order: [...order, quote(col) + (dir === "desc" ? " DESC" : " ASC")] });
    },
    limit(n) {
      return next({ limit: Math.max(0, Math.floor(n)) });
    },
    offset(n) {
      return next({ offset: Math.max(0, Math.floor(n)) });
    },
    all() {
      return next({ allowAll: true });
    },

    toSql() {
      const parts: string[] = ["SELECT * FROM " + quote(meta.name)];
      const params: SqlValue[] = [];
      if (conds.length) {
        parts.push("WHERE " + conds.map((c, i) => (i === 0 ? c.sql : c.joiner + " " + c.sql)).join(" "));
        for (const c of conds) params.push(...c.params);
      }
      if (order.length) parts.push("ORDER BY " + order.join(", "));
      if (limitN !== null) parts.push("LIMIT " + limitN);
      if (offsetN !== null) parts.push("OFFSET " + offsetN);
      return { sql: parts.join(" "), params };
    },

    find() {
      const { sql, params } = q.toSql();
      return raw.prepare(sql).all(...bind(params)) as unknown as T[];
    },

    first() {
      const { sql, params } = q.toSql();
      const withLimit = limitN === null ? sql + " LIMIT 1" : sql;
      const row = raw.prepare(withLimit).get(...bind(params)) as unknown as T | undefined;
      return row ?? null;
    },

    count() {
      const parts: string[] = ["SELECT COUNT(*) AS n FROM " + quote(meta.name)];
      const params: SqlValue[] = [];
      if (conds.length) {
        parts.push("WHERE " + conds.map((c, i) => (i === 0 ? c.sql : c.joiner + " " + c.sql)).join(" "));
        for (const c of conds) params.push(...c.params);
      }
      const row = raw.prepare(parts.join(" ")).get(...bind(params)) as unknown as { n: number } | undefined;
      return row?.n ?? 0;
    },

    insert(row) {
      const cols: string[] = [];
      const vals: SqlValue[] = [];
      const unknown: string[] = [];
      for (const [k, v] of Object.entries(row)) {
        if (!meta.columns.has(k)) {
          unknown.push(k);
          continue;
        }
        if (v === undefined) continue;
        cols.push(k);
        vals.push(bind([v])[0] ?? null);
      }
      if (unknown.length) {
        /* 不静默丢字段：模型里没声明说明模型漏了，先喊出来 */
        console.warn("[orm] " + meta.name + " 忽略了模型里没有的字段：" + unknown.join(", "));
      }
      if (!cols.length) throw new Error("insert " + meta.name + "：没有可写字段");
      raw
        .prepare(
          "INSERT INTO " + quote(meta.name) + " (" + cols.map(quote).join(", ") + ") VALUES (" + cols.map(() => "?").join(", ") + ")"
        )
        .run(...vals);
      return cols;
    },

    insertMany(rows) {
      if (!rows.length) return 0;
      let n = 0;
      for (const r of rows) {
        q.insert(r);
        n++;
      }
      return n;
    },

    update(patch) {
      if (!conds.length && !allowAll) {
        throw new Error("update " + meta.name + "：没有 where 条件（真要全表请显式 .all()）");
      }
      const sets: string[] = [];
      const vals: SqlValue[] = [];
      for (const [k, v] of Object.entries(patch)) {
        if (!meta.columns.has(k) || v === undefined) continue;
        sets.push(quote(k) + " = ?");
        vals.push(bind([v])[0] ?? null);
      }
      if (!sets.length) return 0;
      const params: SqlValue[] = [];
      let whereSql = "";
      if (conds.length) {
        whereSql = " WHERE " + conds.map((c, i) => (i === 0 ? c.sql : c.joiner + " " + c.sql)).join(" ");
        for (const c of conds) params.push(...c.params);
      }
      const res = raw.prepare("UPDATE " + quote(meta.name) + " SET " + sets.join(", ") + whereSql).run(...vals, ...bind(params));
      return Number((res as { changes?: number }).changes ?? 0);
    },

    increment(deltas) {
      if (!conds.length && !allowAll) {
        throw new Error("increment " + meta.name + "：没有 where 条件（真要全表请显式 .all()）");
      }
      const sets: string[] = [];
      const vals: SqlValue[] = [];
      for (const [k, v] of Object.entries(deltas)) {
        if (!meta.columns.has(k) || typeof v !== "number" || !Number.isFinite(v)) continue;
        sets.push(quote(k) + " = " + quote(k) + " + ?");
        vals.push(v);
      }
      if (!sets.length) return 0;
      const params: SqlValue[] = [];
      let whereSql = "";
      if (conds.length) {
        whereSql = " WHERE " + conds.map((c, i) => (i === 0 ? c.sql : c.joiner + " " + c.sql)).join(" ");
        for (const c of conds) params.push(...c.params);
      }
      const res = raw.prepare("UPDATE " + quote(meta.name) + " SET " + sets.join(", ") + whereSql).run(...vals, ...bind(params));
      return Number((res as { changes?: number }).changes ?? 0);
    },

    remove() {
      if (!conds.length && !allowAll) {
        throw new Error("remove " + meta.name + "：没有 where 条件（真要清空请显式 .all()）");
      }
      const params: SqlValue[] = [];
      let whereSql = "";
      if (conds.length) {
        whereSql = " WHERE " + conds.map((c, i) => (i === 0 ? c.sql : c.joiner + " " + c.sql)).join(" ");
        for (const c of conds) params.push(...c.params);
      }
      const res = raw.prepare("DELETE FROM " + quote(meta.name) + whereSql).run(...bind(params));
      return Number((res as { changes?: number }).changes ?? 0);
    }
  };

  return q;
}
