import type { Database } from "#core/store/db";
import { dbTable, gte, lt, lte } from "#core/store/orm/index";
import type { Pricing } from "#core/pricing/index";
import type { AccountStore } from "#core/store/accounts";

/**
 * 额度洞察：采样、折算成美元、预测耗尽。
 *
 * ===== 为什么需要采样表 =====
 * Account.usage 只存「最近一次快照」，算不出「1% 额度值多少钱」——
 * 那需要两个时刻的对比。usage_samples 每 5 分钟记一行，就是为了这个。
 *
 * ===== 折算方法（详见 docs/design/pricing.md 第 5 节）=====
 * 某窗口 utilization 涨了 Δu，同时这段时间该号的请求成本合计 Δusd，
 * 于是「窗口 100% ≈ Δusd / Δu × 100 美元」。取最近 7 天的中位数。
 * 样本不足就不给数字 —— 假的精确比没有更糟。
 */
export interface QuotaSample {
  accountId: string;
  /** 毫秒时间戳（必须和 request_logs.ts 一致，否则区间查询是空的） */
  ts: number;
  window: string;
  utilization: number | null;
  resetsAt: number | null;
}

export interface WindowInsight {
  window: string;
  /** 当前百分比（0-100） */
  utilization: number;
  /** 窗口重置时刻（秒） */
  resetsAt: number | null;
  /** 100% 额度折合多少美元（微美元）；null = 样本不足 */
  capacityMicroUsd: number | null;
  /** 已用掉的美元（微美元） */
  usedMicroUsd: number;
  /** 本周期样本数 */
  samples: number;
  /** 预计耗尽时刻（秒）；null = 算不出来 */
  exhaustAt: number | null;
}

export interface AccountQuotaInsight {
  accountId: string;
  label: string;
  plan: string | null;
  windows: WindowInsight[];
}

/** 记一批采样（同一时刻的多窗口） */
export function recordSamples(db: Database, samples: QuotaSample[]): void {
  if (samples.length === 0) return;
  dbTable<Record<string, unknown>>(db, "usage_samples").insertMany(
    samples.map((s) => ({
      account_id: s.accountId,
      ts: s.ts,
      window: s.window,
      utilization: s.utilization,
      resets_at: s.resetsAt
    }))
  );
}

/** 采样表保留期（天）；调用方定时清 */
export function pruneSamples(db: Database, keepDays = 90): void {
  const cutoff = Date.now() - keepDays * 86_400_000;
  dbTable<Record<string, unknown>>(db, "usage_samples").where({ ts: lt(cutoff) }).remove();
}

interface SampleRow {
  account_id: string;
  ts: number;
  window: string;
  utilization: number | null;
  resets_at: number | null;
}

/** 该号在该窗口内、某个时间区间里的请求成本（微美元） */
function costInRange(db: Database, pricing: Pricing, accountId: string, from: number, to: number): number {
  const rows = dbTable<Record<string, unknown>>(db, "request_logs")
    .where({ account_id: accountId })
    .where({ ts: gte(from) })
    .where({ ts: lte(to) })
    .find() as unknown as Array<{
    model: string | null;
    prompt_tokens: number;
    completion_tokens: number;
    cache_creation_tokens: number;
    cache_read_tokens: number;
  }>;

  let sum = 0;
  for (const r of rows) {
    const usage = {
      promptTokens: r.prompt_tokens,
      completionTokens: r.completion_tokens,
      cacheCreationTokens: r.cache_creation_tokens,
      cacheReadTokens: r.cache_read_tokens
    };
    if (usage.promptTokens + usage.completionTokens + usage.cacheCreationTokens + usage.cacheReadTokens === 0) continue;
    sum += pricing.cost(r.model ?? "", usage).microUsd;
  }
  return sum;
}

function median(nums: number[]): number | null {
  if (nums.length === 0) return null;
  const s = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 0 ? (s[mid - 1]! + s[mid]!) / 2 : s[mid]!;
}

/**
 * 一个账号的额度洞察。
 *
 * 逐窗口扫采样点，只在「同一窗口（resetsAt 未变）且利用率上升 ≥3%」的相邻区间
 * 上做折算 —— 跨重置的区间 Δu 会变小甚至为负，必须丢弃。
 */
export function accountInsight(
  db: Database,
  pricing: Pricing,
  account: { id: string; label: string; plan: string | null; windows: Record<string, { utilization: number | null; resetsAt: number | null }> },
  now = Date.now()
): AccountQuotaInsight {
  const weekAgo = now - 7 * 86_400_000;
  const samples = dbTable<Record<string, unknown>>(db, "usage_samples")
    .where({ account_id: account.id })
    .where({ ts: gte(weekAgo) })
    .orderBy("ts")
    .find() as unknown as SampleRow[];

  const byWindow = new Map<string, SampleRow[]>();
  for (const s of samples) {
    if (typeof s.utilization !== "number") continue;
    const list = byWindow.get(s.window) ?? [];
    list.push(s);
    byWindow.set(s.window, list);
  }

  const windows: WindowInsight[] = [];
  for (const [name, w] of Object.entries(account.windows)) {
    const util = typeof w.utilization === "number" ? Math.round(w.utilization * 100) : 0;
    const list = byWindow.get(name) ?? [];
    const capacities: number[] = [];

    for (let i = 1; i < list.length; i++) {
      const a = list[i - 1]!;
      const b = list[i]!;
      /* 窗口换过（重置时刻变了）就跳过这一段 */
      if (a.resets_at !== b.resets_at) continue;
      const du = (b.utilization ?? 0) - (a.utilization ?? 0);
      if (du < 0.03) continue;
      const usd = costInRange(db, pricing, account.id, a.ts, b.ts);
      if (usd <= 0) continue;
      capacities.push(usd / du);
    }

    const capacity = median(capacities);
    const usedUsd = costInRange(db, pricing, account.id, weekAgo, now);

    /* 耗尽预测：用最近 6 小时的利用率斜率外推 */
    let exhaustAt: number | null = null;
    const recent = list.filter((s) => s.ts >= now - 6 * 3_600_000);
    if (recent.length >= 2 && util > 0 && util < 100) {
      const first = recent[0]!;
      const last = recent[recent.length - 1]!;
      const dtH = (last.ts - first.ts) / 3_600_000;
      const du = ((last.utilization ?? 0) - (first.utilization ?? 0)) * 100;
      if (dtH > 0.05 && du > 0 && first.resets_at === last.resets_at) {
        const hoursLeft = ((100 - util) / du) * dtH;
        exhaustAt = Math.floor((now + hoursLeft * 3_600_000) / 1000);
      }
    }

    windows.push({
      window: name,
      utilization: util,
      resetsAt: w.resetsAt ?? null,
      capacityMicroUsd: capacity === null ? null : Math.round(capacity),
      usedMicroUsd: usedUsd,
      samples: list.length,
      exhaustAt
    });
  }

  return { accountId: account.id, label: account.label, plan: account.plan, windows };
}

/** 全池洞察（面板用；号多时按需调用而不是每帧） */
export function poolInsight(db: Database, pricing: Pricing, accounts: AccountStore, now = Date.now()): AccountQuotaInsight[] {
  return accounts
    .list()
    .filter((a) => a.kind === "oauth")
    .map((a) =>
      accountInsight(
        db,
        pricing,
        { id: a.id, label: a.label, plan: a.usage?.subscriptionType ?? null, windows: a.usage?.windows ?? {} },
        now
      )
    );
}
