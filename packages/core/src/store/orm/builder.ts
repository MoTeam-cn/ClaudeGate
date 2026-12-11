import type { DatabaseSync } from "node:sqlite";

import { bind } from "#core/store/db";
import { assertColumn, quote, type CompiledQuery, type Op, type RawSource, type SqlValue, type TableMeta, type WhereInput, type WhereValue } from "#core/store/orm/types";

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

  /**
   * 有则累加、无则插入（`ON CONFLICT ... DO UPDATE`）。
   *
   * `add` 里列的列走「旧值 + 新值」，其余列直接覆盖。计数类字段必须用 add，
   * 否则并发下后写的那次会把先写的覆盖掉。
   */
  upsert(row: Partial<T>, opts: { onConflict: Array<keyof T & string>; add?: Array<keyof T & string> }): number;

  /** 按某列分组计数：SELECT col, COUNT(*) GROUP BY col */
  groupCount(col: keyof T & string): Array<{ key: SqlValue; n: number }>;

  /** 多列分组计数：每组返回各列的值加一个 n */
  groupCountOf(cols: Array<keyof T & string>): Array<Record<string, SqlValue> & { n: number }>;

  /** 多列求和：`{ total: ["a", "b"] }` → SUM(a + b) AS total */
  sums(spec: Record<string, Array<keyof T & string>>): Record<string, number>;
}

interface Cond {
  sql: string;
  params: SqlValue[];
  joiner: "AND" | "OR";
}

/**
 * 把若干条件渲染成 WHERE 子句。
 *
 * **括号不能省**：SQL 里 AND 优先级高于 OR，`a OR b AND c` 会被解析成 `a OR (b AND c)`。
 * 以前是直接按 joiner 拼字符串，`where({x}).orWhere({a}).orWhere({b})` 这类写法会得到
 * 完全错误的结果 —— 先把连续的 OR 项合成一组、整组加括号，才是调用方想要的意思。
 */
function buildWhere(conds: Cond[]): { sql: string; params: SqlValue[] } {
  if (!conds.length) return { sql: "", params: [] };
  const chunks: string[] = [];
  const params: SqlValue[] = [];
  let group: string[] = [];
  const flushGroup = (): void => {
    if (!group.length) return;
    chunks.push(group.length === 1 ? group[0] : "(" + group.join(" OR ") + ")");
    group = [];
  };
  for (let i = 0; i < conds.length; i++) {
    const c = conds[i];
    if (i === 0) {
      group.push(c.sql);
    } else if (c.joiner === "OR") {
      group.push(c.sql);
    } else {
      flushGroup();
      group.push(c.sql);
    }
    params.push(...c.params);
  }
  flushGroup();
  /* 单个条件不加外层括号，SQL 读起来干净些 */
  return { sql: chunks.length === 1 ? chunks[0] : chunks.join(" AND "), params };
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
      const w = buildWhere(conds);
      if (w.sql) parts.push("WHERE " + w.sql);
      if (order.length) parts.push("ORDER BY " + order.join(", "));
      if (limitN !== null) parts.push("LIMIT " + limitN);
      if (offsetN !== null) parts.push("OFFSET " + offsetN);
      return { sql: parts.join(" "), params: w.params };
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
      const w = buildWhere(conds);
      const sql = "SELECT COUNT(*) AS n FROM " + quote(meta.name) + (w.sql ? " WHERE " + w.sql : "");
      const row = raw.prepare(sql).get(...bind(w.params)) as unknown as { n: number } | undefined;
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
      const w = buildWhere(conds);
      const whereSql = w.sql ? " WHERE " + w.sql : "";
      const res = raw.prepare("UPDATE " + quote(meta.name) + " SET " + sets.join(", ") + whereSql).run(...vals, ...bind(w.params));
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
      const w = buildWhere(conds);
      const whereSql = w.sql ? " WHERE " + w.sql : "";
      const res = raw.prepare("UPDATE " + quote(meta.name) + " SET " + sets.join(", ") + whereSql).run(...vals, ...bind(w.params));
      return Number((res as { changes?: number }).changes ?? 0);
    },

    remove() {
      if (!conds.length && !allowAll) {
        throw new Error("remove " + meta.name + "：没有 where 条件（真要清空请显式 .all()）");
      }
      const w = buildWhere(conds);
      const whereSql = w.sql ? " WHERE " + w.sql : "";
      const res = raw.prepare("DELETE FROM " + quote(meta.name) + whereSql).run(...bind(w.params));
      return Number((res as { changes?: number }).changes ?? 0);
    },

    upsert(row, opts) {
      const cols: string[] = [];
      const vals: SqlValue[] = [];
      for (const [k, v] of Object.entries(row)) {
        if (!meta.columns.has(k) || v === undefined) continue;
        cols.push(k);
        vals.push(bind([v])[0] ?? null);
      }
      if (!cols.length) throw new Error("upsert " + meta.name + "：没有可写字段");
      for (const c of opts.onConflict) assertColumn(meta, c);
      const conflict = opts.onConflict.map((c) => quote(c)).join(", ");
      const addSet = new Set((opts.add ?? []).map(String));
      for (const c of addSet) assertColumn(meta, c);
      /*
       * 冲突时：add 里的列做加法，其余列覆盖。
       * 一个都不更新的话（所有列都是冲突键）就 DO NOTHING，免得写空 SET 报语法错。
       */
      const updates = cols
        .filter((c) => !opts.onConflict.includes(c as keyof T & string) && meta.columns.has(c))
        .map((c) => quote(c) + " = " + (addSet.has(c) ? quote(c) + " + excluded." + quote(c) : "excluded." + quote(c)));
      const tail = updates.length ? " DO UPDATE SET " + updates.join(", ") : " DO NOTHING";
      const res = raw
        .prepare(
          "INSERT INTO " + quote(meta.name) + " (" + cols.map(quote).join(", ") + ") VALUES (" + cols.map(() => "?").join(", ") + ")" +
            " ON CONFLICT(" + conflict + ")" + tail
        )
        .run(...vals);
      return Number((res as { changes?: number }).changes ?? 0);
    },

    groupCount(col) {
      assertColumn(meta, col);
      const w = buildWhere(conds);
      const whereSql = w.sql ? " WHERE " + w.sql : "";
      const rows = raw
        .prepare("SELECT " + quote(col) + " AS k, COUNT(*) AS n FROM " + quote(meta.name) + whereSql + " GROUP BY " + quote(col))
        .all(...bind(w.params)) as unknown as Array<{ k: SqlValue; n: number }>;
      return rows.map((r) => ({ key: r.k, n: r.n }));
    },

    groupCountOf(cols) {
      if (!cols.length) throw new Error("groupCountOf " + meta.name + "：至少要一列");
      for (const c of cols) assertColumn(meta, c);
      const list = cols.map(quote).join(", ");
      const w = buildWhere(conds);
      const rows = raw
        .prepare(
          "SELECT " + list + ", COUNT(*) AS n FROM " + quote(meta.name) + (w.sql ? " WHERE " + w.sql : "") + " GROUP BY " + list
        )
        .all(...bind(w.params)) as unknown as Array<Record<string, SqlValue>>;
      return rows.map((r) => ({ ...r, n: Number(r.n) })) as Array<Record<string, SqlValue> & { n: number }>;
    },

    sums(spec) {
      const selects: string[] = [];
      for (const [alias, cols] of Object.entries(spec)) {
        if (!cols.length) continue;
        for (const c of cols) assertColumn(meta, c);
        selects.push("COALESCE(SUM(" + cols.map(quote).join(" + ") + "), 0) AS " + quote(alias));
      }
      if (!selects.length) return {};
      const w = buildWhere(conds);
      const whereSql = w.sql ? " WHERE " + w.sql : "";
      const row = raw
        .prepare("SELECT " + selects.join(", ") + " FROM " + quote(meta.name) + whereSql)
        .get(...bind(w.params)) as unknown as Record<string, number> | undefined;
      const out: Record<string, number> = {};
      for (const alias of Object.keys(spec)) out[alias] = Number(row?.[alias] ?? 0);
      return out;
    }
  };

  return q;
}
