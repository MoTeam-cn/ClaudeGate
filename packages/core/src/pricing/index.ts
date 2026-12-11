import fs from "node:fs";
import path from "node:path";

import type { Config } from "#core/types";
import { requestRaw } from "#core/net/request";
import type { SettingsStore } from "#core/store/settings";

import { costOf, findPrice, formatUsd, normalizeModel } from "#core/pricing/cost";
import {
  createPricingRemote,
  compiledTable,
  DEFAULT_PRICING_URLS,
  validateTable,
  type FetchOutcome
} from "#core/pricing/remote";
import type { ModelPrice, PricingState, PricingTableFile, TokenUsage } from "#core/pricing/types";

export { costOf, findPrice, formatUsd, normalizeModel } from "#core/pricing/cost";
export { validateTable } from "#core/pricing/remote";
export type { ModelPrice, PricingState, TokenUsage } from "#core/pricing/types";

/**
 * 价目的三层合成。
 *
 *   override  面板里手改的单个模型（存 settings，同步永远冲不掉）
 *   cached    运行时拉到的、落在 data/ 里的那份
 *   compiled  镜像里编进去的那份（打包时来自 pricing 分支）
 */
const OVERRIDE_KEY = "pricingOverrides";
const STALE_MS = 7 * 24 * 3600 * 1000;

export interface Pricing {
  /** 合成后的价目表（override 已合并） */
  models(): ModelPrice[];
  price(model: string): ModelPrice | null;
  cost(model: string, usage: TokenUsage, ttl?: "5m" | "1h"): ReturnType<typeof costOf>;
  state(): PricingState;
  /** 面板：改一个模型的价格 */
  setOverride(id: string, patch: Partial<ModelPrice>): PricingState;
  clearOverride(id?: string): PricingState;
  /** 面板：立即拉一次 */
  reload(): Promise<FetchOutcome>;
  /** 启动时调用（读缓存 + 可选首次拉取） */
  start(): void;
  stop(): void;
  /** 手工导入整份表（面板粘贴 JSON） */
  importTable(text: string): { ok: boolean; error?: string; changed: number };
}

export function createPricing(cfg: Config, settings: SettingsStore): Pricing {
  const urls = (cfg.pricingUrls && cfg.pricingUrls.length > 0 ? cfg.pricingUrls : DEFAULT_PRICING_URLS).slice();
  const remote = createPricingRemote({
    urls,
    cacheFile: cfg.dataDir + "/pricing-cache.json",
    fetchText: async (url, etag) => {
      /* 走 cfg.agent：跟其它出站一样受代理由与出站守卫约束 */
      const res = await requestRaw(url, {
        cfg,
        timeoutMs: 15000,
        headers: etag ? { "if-none-match": etag, accept: "application/json" } : { accept: "application/json" }
      });
      return { status: res.status, body: res.text, etag: String(res.headers.etag ?? "") || undefined };
    }
  });

  let compiled = compiledFromDisk() ?? compiledTable();
  let timer: NodeJS.Timeout | null = null;
  let overriding: Record<string, Partial<ModelPrice>> = readOverrides();

  /**
   * 镜像里那份价目表：打包时由 CI 从 pricing 分支取最新 json 放进 /app/pricing/。
   * 读到了就用它当 compiled 层 —— 这样离线环境下也是「发版当天」的价格。
   */
  function compiledFromDisk(): PricingTableFile | null {
    const candidates = [path.resolve("pricing/latest.json"), path.join(cfg.dataDir, "../pricing/latest.json")];
    for (const file of candidates) {
      try {
        const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as PricingTableFile;
        if (!validateTable(parsed, null)) return parsed;
      } catch {
        /* 没有就算了，退回内置表 */
      }
    }
    return null;
  }

  function readOverrides(): Record<string, Partial<ModelPrice>> {
    try {
      const raw = settings.get(OVERRIDE_KEY, "{}") ?? "{}";
      const parsed = JSON.parse(raw) as Record<string, Partial<ModelPrice>>;
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }

  function writeOverrides(): void {
    try {
      settings.set(OVERRIDE_KEY, JSON.stringify(overriding));
    } catch {
      /* 存不进去就只在内存里生效，不阻塞面板 */
    }
  }

  /** 当前生效的原始表（不含 override） */
  function baseTable(): PricingTableFile {
    return remote.current() ?? compiled;
  }

  function models(): ModelPrice[] {
    const base = baseTable().models;
    const out: ModelPrice[] = [];
    for (const m of base) {
      const o = overriding[m.id];
      out.push(o ? { ...m, ...o } : m);
    }
    /* 手改了 base 里没有的模型 id：也让它生效（自建中转常见） */
    for (const [id, o] of Object.entries(overriding)) {
      if (!base.some((m) => m.id === id) && typeof o.input === "number" && typeof o.output === "number") {
        out.push({ id, label: o.label ?? id, input: o.input, output: o.output, ...o });
      }
    }
    return out;
  }

  function state(): PricingState {
    const base = baseTable();
    const dynamic = remote.current();
    const source = Object.keys(overriding).length > 0 ? "override" : dynamic ? "cached" : "compiled";
    const asOf = Date.parse(base.asOf) || null;
    return {
      source,
      asOf,
      sourceUrl: base.sourceUrl,
      models: models().length,
      overrides: Object.keys(overriding).length,
      lastFetchAt: remote.lastFetchAt(),
      lastError: remote.lastError(),
      stale: asOf !== null && Date.now() - asOf > STALE_MS
    };
  }

  async function reload(): Promise<FetchOutcome> {
    return remote.fetchOnce();
  }

  function start(): void {
    remote.loadCache();
    if (cfg.pricingRefreshSec <= 0) return;
    /* 启动后先拉一次（不阻塞启动），之后按间隔轮询 */
    setTimeout(() => void reload().catch(() => undefined), 5000).unref?.();
    timer = setInterval(() => void reload().catch(() => undefined), cfg.pricingRefreshSec * 1000);
    timer.unref?.();
  }

  function stop(): void {
    if (timer) clearInterval(timer);
    timer = null;
  }

  function importTable(text: string): { ok: boolean; error?: string; changed: number } {
    let parsed: PricingTableFile;
    try {
      parsed = JSON.parse(text) as PricingTableFile;
    } catch {
      return { ok: false, error: "不是合法 JSON", changed: 0 };
    }
    const bad = validateTable(parsed, baseTable());
    if (bad) return { ok: false, error: bad, changed: 0 };

    /* 只把「与当前不同」的项写成 override —— 保留出处可追溯 */
    const before = new Map(models().map((m) => [m.id, m]));
    let changed = 0;
    for (const m of parsed.models) {
      const old = before.get(m.id);
      if (!old || old.input !== m.input || old.output !== m.output) {
        overriding[m.id] = { input: m.input, output: m.output, label: m.label };
        changed++;
      }
    }
    if (changed > 0) writeOverrides();
    return { ok: true, changed };
  }

  return {
    models,
    price: (m) => findPrice(models(), m),
    cost: (m, usage, ttl) => costOf(models(), m, usage, ttl),
    state,
    setOverride(id, patch) {
      const key = normalizeModel(id);
      if (!key) return state();
      const price = findPrice(models(), key);
      overriding[key] = {
        ...(overriding[key] ?? {}),
        ...patch,
        label: patch.label ?? overriding[key]?.label ?? price?.label ?? key
      };
      writeOverrides();
      return state();
    },
    clearOverride(id) {
      if (id) delete overriding[normalizeModel(id)];
      else overriding = {};
      writeOverrides();
      return state();
    },
    reload,
    start,
    stop,
    importTable
  };
}
