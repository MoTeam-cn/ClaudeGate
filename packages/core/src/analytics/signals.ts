import type { Database } from "#core/store/db";
import { dbTable, gte, lte, ne } from "#core/store/orm/index";

/**
 * 风控信号。
 *
 * 请求日志里有原始记录，但回答不了「从几点开始不对」。这里做三件事：
 *   1. 失败分布（按小时分桶，可按账号/模型拆）
 *   2. 异常账号（最近 24h 失败率 vs 前 24h，涨幅最大的排前面）
 *   3. 风控时间线（第一个 429、第一个 403 这类事件按时间排）
 *
 * 一律现算，不落预聚合表 —— 单机日志量现算够用，少一层「聚合和明细对不上」。
 */
export type SignalGroupBy = "hour" | "account" | "model";

export interface FailureBucket {
  key: string;
  label: string;
  total: number;
  /** 按状态分类：429 / 403 / 5xx / other */
  r429: number;
  r403: number;
  r5xx: number;
  other: number;
}

export interface AnomalyRow {
  accountId: string | null;
  label: string;
  recent: number;
  recentErrors: number;
  before: number;
  beforeErrors: number;
  /** 变化率：用 max(beforeRate, 1%) 做分母，避免小样本炸出 1000% */
  delta: number;
  recentRate: number;
}

export interface TimelineEvent {
  at: number;
  kind: "429" | "403" | "5xx" | "block" | "quota";
  label: string;
  count: number;
  detail: string;
}

function hourLabel(ts: number): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, "0");
  return p(d.getMonth() + 1) + "-" + p(d.getDate()) + " " + p(d.getHours()) + ":00";
}

function classify(status: number | null, outcome: string): "429" | "403" | "5xx" | "other" {
  if (status === 429) return "429";
  if (status === 403) return "403";
  if (status !== null && status >= 500) return "5xx";
  return "other";
}

interface Row  extends Record<string, unknown> {
  ts: number;
  account_id: string | null;
  account_label: string | null;
  model: string | null;
  status: number | null;
  outcome: string;
  block_reason: string | null;
}

export function failureBuckets(
  db: Database,
  opts: { from: number; to: number; groupBy: SignalGroupBy }
): FailureBucket[] {
  /* 「失败或状态码 >= 400」是一组 OR，builder 负责括起来，不会被前后 AND 切断 */
  const rows = dbTable<Row>(db, "request_logs")
    .where({ ts: gte(opts.from) })
    .where({ ts: lte(opts.to) })
    .where({ outcome: ne("ok") })
    .orWhere({ status: gte(400) })
    .orderBy("ts")
    .find();

  const map = new Map<string, FailureBucket>();
  for (const r of rows) {
    let key: string;
    let label: string;
    if (opts.groupBy === "account") {
      key = r.account_id ?? "-";
      label = r.account_label ?? "(未命中账号)";
    } else if (opts.groupBy === "model") {
      key = r.model ?? "-";
      label = r.model ?? "未知模型";
    } else {
      /* 小时桶：取整到小时 */
      const slot = Math.floor(r.ts / 3_600_000) * 3_600_000;
      key = String(slot);
      label = hourLabel(slot);
    }
    let b = map.get(key);
    if (!b) {
      b = { key, label, total: 0, r429: 0, r403: 0, r5xx: 0, other: 0 };
      map.set(key, b);
    }
    b.total += 1;
    const c = classify(r.status, r.outcome);
    if (c === "429") b.r429 += 1;
    else if (c === "403") b.r403 += 1;
    else if (c === "5xx") b.r5xx += 1;
    else b.other += 1;
  }
  return [...map.values()].sort((a, b) => (opts.groupBy === "hour" ? Number(a.key) - Number(b.key) : b.total - a.total));
}

/** 最近 24h 与「再往前 24h」对比，找出失败率涨幅最大的账号 */
export function anomalies(db: Database, now = Date.now()): AnomalyRow[] {
  const day = 86_400_000;
  const rows = dbTable<Row>(db, "request_logs")
    .where({ ts: gte(now - 2 * day) })
    .find() as unknown as Array<{ ts: number; account_id: string | null; account_label: string | null; outcome: string }>;

  const acc = new Map<string, AnomalyRow>();
  const touch = (id: string | null, label: string | null): AnomalyRow => {
    const key = id ?? "-";
    let row = acc.get(key);
    if (!row) {
      row = { accountId: id, label: label ?? "(未命中账号)", recent: 0, recentErrors: 0, before: 0, beforeErrors: 0, delta: 0, recentRate: 0 };
      acc.set(key, row);
    }
    return row;
  };

  for (const r of rows) {
    const recent = r.ts >= now - day;
    const row = touch(r.account_id, r.account_label);
    if (recent) {
      row.recent += 1;
      if (r.outcome !== "ok") row.recentErrors += 1;
    } else {
      row.before += 1;
      if (r.outcome !== "ok") row.beforeErrors += 1;
    }
  }

  const out = [...acc.values()].map((r) => {
    const recentRate = r.recent > 0 ? r.recentErrors / r.recent : 0;
    const beforeRate = r.before > 0 ? r.beforeErrors / r.before : 0;
    /* 分母至少 1%：小样本的「从 0 到 1」不该显示成无穷大 */
    const delta = (recentRate - beforeRate) / Math.max(beforeRate, 0.01);
    return { ...r, recentRate, delta };
  });

  return out
    /* 没有账号的请求（被拦截/未鉴权）不参与账号异常判断 —— 它们不是账号 */
    .filter((r) => r.recent > 0 && r.accountId !== null)
    .sort((a, b) => b.delta - a.delta)
    .slice(0, 12);
}

/** 风控时间线：把「第一个 429 / 403 / 5xx」按小时聚出来 */
export function timeline(db: Database, opts: { from: number; to: number }): TimelineEvent[] {
  const rows = dbTable<Row>(db, "request_logs")
    .where({ ts: gte(opts.from) })
    .where({ ts: lte(opts.to) })
    .where({ outcome: ne("ok") })
    .orWhere({ status: gte(400) })
    .orderBy("ts")
    .find();

  const map = new Map<string, TimelineEvent>();
  for (const r of rows) {
    const kind: TimelineEvent["kind"] =
      r.status === 429 ? "429" : r.status === 403 ? "403" : (r.status ?? 0) >= 500 ? "5xx" : r.block_reason ? "block" : "quota";
    const slot = Math.floor(r.ts / 3_600_000) * 3_600_000;
    const key = kind + "@" + slot;
    const cur = map.get(key);
    if (cur) {
      cur.count += 1;
    } else {
      map.set(key, {
        at: slot,
        kind,
        label: hourLabel(slot),
        count: 1,
        detail: r.block_reason ?? r.account_label ?? ""
      });
    }
  }
  return [...map.values()].sort((a, b) => a.at - b.at);
}

/** 单条请求的完整明细（下钻用） */
export function requestDetail(db: Database, id: string): Record<string, unknown> | null {
  return dbTable<Row>(db, "request_logs").where({ id }).first() ?? null;
}

export interface AuthOffender {
  ip: string;
  count: number;
}

/**
 * 最近一段时间认证失败最多的来源 IP —— 「认证风控」卡片用。
 *
 * 只统计 401（鉴权没过）。被风控拦下的 429 不逐条落库（见 dispatch 的 authBlockedSilent），
 * 所以这里回答的是「谁在猜」，拦截了多少次在 authGuard.snapshot() 里。
 */
export function authOffenders(db: Database, since: number, limit = 10): AuthOffender[] {
  const rows = dbTable<Row>(db, "request_logs")
    .where({ ts: gte(since) })
    .where({ status: 401 })
    .groupCountOf(["client_ip"]);
  return rows
    .map((r) => ({ ip: String(r.client_ip ?? "unknown"), count: Number(r.n) }))
    .filter((r) => r.count > 0)
    .sort((a, b) => b.count - a.count)
    .slice(0, limit);
}
