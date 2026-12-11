import fs from "node:fs";
import path from "node:path";

import type { PricingTableFile } from "#core/pricing/types";
import { builtinModels } from "#core/pricing/table";

/**
 * 运行时拉取价目表。
 *
 * 几个刻意的选择：
 *
 * · **多候选 URL 依次尝试** —— raw.githubusercontent.com 在国内经常不通，
 *   只有一条路等于没有。
 * · **成功就落盘** —— 重启不依赖网络；拉不到也不至于用一份几年前的价。
 * · **asOf 只准前进** —— 镜像站同步延迟时会回退到旧价，那比不更新更糟。
 * · **校验不通过就整份丢弃** —— 宁可继续用旧价，也不能把错价写进账本。
 */

export const DEFAULT_PRICING_URLS = [
  "https://raw.githubusercontent.com/MoTeam-cn/ClaudeGate/pricing/latest.json",
  "https://cdn.jsdelivr.net/gh/MoTeam-cn/ClaudeGate@pricing/latest.json",
  "https://ghproxy.net/https://raw.githubusercontent.com/MoTeam-cn/ClaudeGate/pricing/latest.json"
];

export interface RemoteOptions {
  urls: string[];
  cacheFile: string;
  /** 拉取用的 fetch（注入以便测试，也为了复用网关自己的出口/代理） */
  fetchText?: (url: string, etag?: string) => Promise<{ status: number; body: string; etag?: string }>;
  now?: () => number;
}

export interface FetchOutcome {
  ok: boolean;
  table: PricingTableFile | null;
  sourceUrl: string;
  error: string | null;
  /** 304 = 没变化 */
  notModified: boolean;
}

/** 一份价目表的最低要求：字段齐、数量够、价格在合理区间 */
export function validateTable(raw: unknown, prev?: PricingTableFile | null): string | null {
  const t = raw as PricingTableFile;
  if (!t || typeof t !== "object") return "不是对象";
  if (t.schema !== 1) return "schema 不是 1";
  if (typeof t.asOf !== "string" || !t.asOf) return "缺 asOf";
  if (!Array.isArray(t.models) || t.models.length === 0) return "models 为空";

  for (const m of t.models) {
    if (!m || typeof m.id !== "string" || !m.id) return "模型缺 id";
    if (typeof m.input !== "number" || typeof m.output !== "number") return "模型 " + m.id + " 缺 input/output";
    for (const [k, v] of [
      ["input", m.input],
      ["output", m.output]
    ] as Array<[string, number]>) {
      if (!(v > 0) || v > 1000) return "模型 " + m.id + " 的 " + k + " 越界：" + v;
    }
    if (typeof m.cacheRead === "number" && !(m.cacheRead > 0)) return "模型 " + m.id + " 的 cacheRead 非法";
  }

  if (prev && prev.models.length > 0) {
    /* 解析器只抓到半个表格的典型特征 */
    if (t.models.length < prev.models.length * 0.8) {
      return "模型数从 " + prev.models.length + " 掉到 " + t.models.length + "，疑似解析不全";
    }
  }
  return null;
}

function readCache(file: string): PricingTableFile | null {
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as PricingTableFile;
    return validateTable(raw) ? null : raw;
  } catch {
    return null;
  }
}

export interface PricingRemote {
  /** 启动时读一次缓存（不联网） */
  loadCache(): PricingTableFile | null;
  /** 拉一次；返回结果的 table 已经通过校验 */
  fetchOnce(): Promise<FetchOutcome>;
  /** 拉到的表（内存里那份） */
  current(): PricingTableFile | null;
  lastError(): string | null;
  lastFetchAt(): number | null;
}

export function createPricingRemote(opts: RemoteOptions): PricingRemote {
  const now = opts.now ?? Date.now;
  let current: PricingTableFile | null = null;
  let lastError: string | null = null;
  let lastFetchAt: number | null = null;
  let etag: string | undefined;

  function loadCache(): PricingTableFile | null {
    current = readCache(opts.cacheFile);
    return current;
  }

  async function fetchOnce(): Promise<FetchOutcome> {
    const fetchText = opts.fetchText;
    if (!fetchText || opts.urls.length === 0) {
      return { ok: false, table: null, sourceUrl: "", error: "未配置拉取能力", notModified: false };
    }
    const errors: string[] = [];

    for (const url of opts.urls) {
      try {
        const r = await fetchText(url, etag);
        if (r.status === 304) {
          lastFetchAt = now();
          lastError = null;
          return { ok: true, table: current, sourceUrl: url, error: null, notModified: true };
        }
        if (r.status !== 200) {
          errors.push(url + " → HTTP " + r.status);
          continue;
        }
        let parsed: PricingTableFile;
        try {
          parsed = JSON.parse(r.body) as PricingTableFile;
        } catch {
          errors.push(url + " → 不是 JSON");
          continue;
        }
        const bad = validateTable(parsed, current);
        if (bad) {
          errors.push(url + " → " + bad);
          continue;
        }
        /* asOf 只准前进：镜像站同步延迟时会给出更旧的表 */
        if (current && Date.parse(parsed.asOf) <= Date.parse(current.asOf)) {
          lastFetchAt = now();
          lastError = null;
          return { ok: true, table: current, sourceUrl: url, error: null, notModified: true };
        }

        current = parsed;
        etag = r.etag;
        lastFetchAt = now();
        lastError = null;
        try {
          fs.mkdirSync(path.dirname(opts.cacheFile), { recursive: true });
          fs.writeFileSync(opts.cacheFile, JSON.stringify(parsed, null, 2));
        } catch {
          /* 落盘失败不影响本次生效，下次启动会退回镜像内置 */
        }
        return { ok: true, table: parsed, sourceUrl: url, error: null, notModified: false };
      } catch (e) {
        errors.push(url + " → " + (e instanceof Error ? e.message : String(e)));
      }
    }

    lastError = errors.join("; ") || "全部候选地址都失败";
    lastFetchAt = now();
    return { ok: false, table: null, sourceUrl: "", error: lastError, notModified: false };
  }

  return {
    loadCache,
    fetchOnce,
    current: () => current,
    lastError: () => lastError,
    lastFetchAt: () => lastFetchAt
  };
}

/** 兜底：CI 没跑过、缓存也没有时用的内置表 */
export function compiledTable(): PricingTableFile {
  return {
    schema: 1,
    asOf: "2026-12-08T00:00:00Z",
    sourceUrl: "https://platform.claude.com/docs/en/about-claude/pricing",
    sourceHash: "builtin",
    models: builtinModels()
  };
}
