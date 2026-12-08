import type { Database } from "#core/store/db";
import type { Pricing } from "#core/pricing/index";

/**
 * 用量账本。
 *
 * 从 request_logs 现算，不落预聚合表 —— 单机网关的日志量（万级到十万级）
 * 现算完全够，加一张聚合表就多一份「聚合和明细对不上」的麻烦。
 *
 * 金额一律用微美元整数（1 USD = 1e6）累加，避免浮点误差。
 */
export type Range = "day" | "week" | "month" | "all";
export type GroupBy = "model" | "key" | "account" | "day";

export interface MoneyBucket {
  key: string;
  label: string;
  requests: number;
  promptTokens: number;
  completionTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  microUsd: number;
  /** 这些请求里有多少条查不到价（金额按 0 计） */
  unpriced: number;
}

export interface MoneySummary {
  from: number;
  to: number;
  range: Range;
  groupBy: GroupBy;
  total: MoneyBucket;
  buckets: MoneyBucket[];
  /** 按天的时间序列（range 支持时都给，前端画图用） */
  series: Array<{ day: string; microUsd: number; requests: number }>;
}

interface Row {
  ts: number;
  model: string | null;
  api_key_id: string | null;
  api_key_name: string | null;
  account_id: string | null;
  account_label: string | null;
  prompt_tokens: number;
  completion_tokens: number;
  cache_creation_tokens: number;
  cache_read_tokens: number;
}

export function rangeStart(range: Range, now = Date.now()): number {
  const day = 24 * 3600 * 1000;
  switch (range) {
    case "day":
      return now - day;
    case "week":
      return now - 7 * day;
    case "month":
      return now - 30 * day;
    default:
      return 0;
  }
}

function dayOf(ts: number): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, "0");
  return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate());
}

function groupKeyOf(row: Row, by: GroupBy, day: string): { key: string; label: string } {
  switch (by) {
    case "model":
      return { key: row.model ?? "未知模型", label: row.model ?? "未知模型" };
    case "key":
      return { key: row.api_key_id ?? "-", label: row.api_key_name ?? "(已删除的 Key)" };
    case "account":
      return { key: row.account_id ?? "-", label: row.account_label ?? "(未命中账号)" };
    default:
      return { key: day, label: day };
  }
}

function emptyBucket(key: string, label: string): MoneyBucket {
  return {
    key,
    label,
    requests: 0,
    promptTokens: 0,
    completionTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    microUsd: 0,
    unpriced: 0
  };
}

function addInto(b: MoneyBucket, row: Row, microUsd: number, unpriced: boolean): void {
  b.requests += 1;
  b.promptTokens += row.prompt_tokens;
  b.completionTokens += row.completion_tokens;
  b.cacheCreationTokens += row.cache_creation_tokens;
  b.cacheReadTokens += row.cache_read_tokens;
  b.microUsd += microUsd;
  if (unpriced) b.unpriced += 1;
}

export function summarize(
  db: Database,
  pricing: Pricing,
  opts: { range: Range; groupBy: GroupBy; now?: number }
): MoneySummary {
  const now = opts.now ?? Date.now();
  const from = rangeStart(opts.range, now);
  const rows = db.raw
    .prepare(
      "SELECT ts, model, api_key_id, api_key_name, account_id, account_label," +
        " prompt_tokens, completion_tokens, cache_creation_tokens, cache_read_tokens" +
        " FROM request_logs WHERE ts >= ? ORDER BY ts"
    )
    .all(from) as unknown as Row[];

  const total = emptyBucket("total", "合计");
  const buckets = new Map<string, MoneyBucket>();
  const series = new Map<string, { microUsd: number; requests: number }>();
  const models = pricing.models();

  for (const row of rows) {
    const usage = {
      promptTokens: row.prompt_tokens,
      completionTokens: row.completion_tokens,
      cacheCreationTokens: row.cache_creation_tokens,
      cacheReadTokens: row.cache_read_tokens
    };
    /* 四项全零（比如被拦截的请求）不参与金额，但也不该被当成「未定价」 */
    const hasTokens = usage.promptTokens + usage.completionTokens + usage.cacheCreationTokens + usage.cacheReadTokens > 0;
    const cost = hasTokens
      ? pricing.cost(row.model ?? "", usage)
      : { microUsd: 0, unpriced: false };

    const day = dayOf(row.ts);
    const g = groupKeyOf(row, opts.groupBy, day);
    let b = buckets.get(g.key);
    if (!b) {
      b = emptyBucket(g.key, g.label);
      buckets.set(g.key, b);
    }
    addInto(b, row, cost.microUsd, !!cost.unpriced);
    addInto(total, row, cost.microUsd, !!cost.unpriced);

    const s = series.get(day) ?? { microUsd: 0, requests: 0 };
    s.microUsd += cost.microUsd;
    s.requests += 1;
    series.set(day, s);
  }

  return {
    from,
    to: now,
    range: opts.range,
    groupBy: opts.groupBy,
    total,
    buckets: [...buckets.values()].sort((a, b) => b.microUsd - a.microUsd),
    series: [...series.entries()]
      .sort((a, b) => (a[0] < b[0] ? -1 : 1))
      .map(([day, v]) => ({ day, microUsd: v.microUsd, requests: v.requests }))
  };
}

/** models 只用来判断「有没有定价」，避免未定价被误算成 0 美元 */
export function hasPricing(pricing: Pricing, model: string): boolean {
  return pricing.price(model) !== null;
}
