import type { DatabaseSync } from "node:sqlite";
import { dbTable, gte } from "#core/store/orm/index";

import { bind } from "#core/store/db";
/**
 * 内存请求桶（不落库）。
 *
 * 面板概览需要 RPM/TPM 曲线与「每个请求走了哪个 key → 哪个账号」的链路，
 * 这些是短时高频数据，写 SQLite 反而浪费 —— 环形桶 + 最近 N 条链路即可。
 *
 * 但**重启后从零开始**这件事不能接受：曲线看的是「最近一小时」，
 * 重启一下前面全空，看着像网关刚崩过。原始明细本来就在 request_logs 里，
 * 所以启动时用 warmMetrics() 把它们折回桶里 —— 桶本身仍然不落库，
 * 只是一次性从持久层重建，代价是一条走索引的 SELECT。
 *
 * 两组桶：
 *   minute: 60 个 1 分钟桶（1 小时曲线）
 *   tenSec: 36 个 10 秒桶（近 6 分钟的 RPM/TPM 瞬时值）
 */
export interface BucketPoint {
  /** 桶起始时间（ms） */
  at: number;
  requests: number;
  tokensIn: number;
  tokensOut: number;
  errors: number;
  /** 状态码 → 次数 */
  statuses: Record<string, number>;
}

export interface RequestTrace {
  at: number;
  key: string;
  account: string;
  model: string;
  status: number;
  tokensIn: number;
  tokensOut: number;
  ms: number;
  /** 真的发到上游了吗（鉴权失败 / 本地拦截为 false） */
  forwarded: boolean;
  /** 请求经过的守卫链（guard/stego/classifier…），按命中顺序 */
  chain: string[];
}

export interface MetricsSnapshot {
  minute: BucketPoint[];
  tenSec: BucketPoint[];
  traces: RequestTrace[];
  rpm: number;
  tpm: number;
}

export interface Metrics {
  record(input: {
    key: string;
    account: string;
    model: string;
    status: number;
    tokensIn?: number;
    tokensOut?: number;
    ms?: number;
    chain?: string[];
    /** 可回填到历史时刻（演示数据 / 测试）；不传就是「现在」 */
    at?: number;
    /**
     * 这条请求真的发到了上游吗？
     * 鉴权失败、被守卫拦下的请求**没有**出网 —— 链路图不能把它们画成流量，
     * 否则「未认证 → 未分配 → 上游」看着像有一条真实的调用链。
     */
    forwarded?: boolean;
  }): void;
  snapshot(): MetricsSnapshot;
}

const MINUTE_BUCKETS = 60;

/** 回填窗口：正好覆盖 minute 桶的长度（1 小时） */
export const WARM_WINDOW_MS = MINUTE_BUCKETS * 60_000;
const TENSEC_BUCKETS = 36;
const TRACE_MAX = 200;

export function createMetrics(): Metrics {
  const minute: BucketPoint[] = [];
  const tenSec: BucketPoint[] = [];
  const traces: RequestTrace[] = [];

  function bucketNow(list: BucketPoint[], sizeMs: number, max: number, when: number): BucketPoint {
    const at = Math.floor(when / sizeMs) * sizeMs;
    let b = list[list.length - 1];
    if (!b || b.at !== at) {
      b = { at, requests: 0, tokensIn: 0, tokensOut: 0, errors: 0, statuses: {} };
      list.push(b);
      if (list.length > max) list.shift();
    }
    return b;
  }

  return {
    record(input): void {
      const at = input.at ?? Date.now();
      const m = bucketNow(minute, 60_000, MINUTE_BUCKETS, at);
      const s = bucketNow(tenSec, 10_000, TENSEC_BUCKETS, at);
      const tin = input.tokensIn ?? 0;
      const tout = input.tokensOut ?? 0;
      for (const b of [m, s]) {
        b.requests++;
        b.tokensIn += tin;
        b.tokensOut += tout;
        if (input.status >= 400) b.errors++;
        const k = String(input.status);
        b.statuses[k] = (b.statuses[k] ?? 0) + 1;
      }
      const trace: RequestTrace = {
        at,
        key: input.key,
        account: input.account,
        model: input.model,
        status: input.status,
        tokensIn: tin,
        tokensOut: tout,
        ms: input.ms ?? 0,
        forwarded: input.forwarded ?? true,
        chain: input.chain ?? []
      };
      traces.unshift(trace);
      if (traces.length > TRACE_MAX) traces.pop();
    },
    snapshot(): MetricsSnapshot {
      /* 未满的当前桶不计入 RPM（半桶会低估）—— 取最近 5 个完整分钟桶均值 */
      const full = minute.slice(-6, -1);
      const win = full.length || 1;
      const rpm = Math.round(full.reduce((a, b) => a + b.requests, 0) / win);
      const tpm = Math.round(full.reduce((a, b) => a + b.tokensIn + b.tokensOut, 0) / win);
      return { minute: [...minute], tenSec: [...tenSec], traces: traces.slice(0, 60), rpm, tpm };
    }
  };
}

/**
 * 这条请求日志是不是「鉴权没过」：没带 key 的 401、未知端点 404、被认证风控拦下的 429。
 * 判据和实时路径（dispatch 里 `if (authState?.ok)` 才 metrics.record）保持一致 ——
 * 有 key 身份（api_key_id 或 api_key_name）才算通过鉴权。
 */
function isAuthRejectedRow(r: WarmRow): boolean {
  if (typeof r.block_reason === "string" && r.block_reason.startsWith("auth_guard")) return true;
  return !r.api_key_id && !r.api_key_name;
}

interface WarmRow extends Record<string, unknown> {
  ts: number;
  upstream_model: string | null;
  api_key_name: string | null;
  api_key_id: string | null;
  account_id: string | null;
  account_label: string | null;
  model: string | null;
  status: number | null;
  outcome: string | null;
  block_reason: string | null;
  duration_ms: number | null;
  prompt_tokens: number | null;
  completion_tokens: number | null;
}

/**
 * 用 request_logs 重建曲线与链路。
 *
 * 两个必须守住的点：
 *  1. **按 ts 升序喂**给 record() —— 桶是按「时间不倒退」增量维护的，
 *     乱序会把同一分钟的请求拆成好几个桶，曲线就会锯齿乱跳
 *  2. ts 兼容秒级老数据（早期版本存过秒），否则回填出 1970 年的桶
 */
export function warmMetrics(metrics: Metrics, raw: DatabaseSync, sinceMs: number): number {
  let rows: WarmRow[];
  try {
    /*
     * 下界取「毫秒值」与「秒值」里更小的那个：早期版本存过秒级 ts，
     * 直接拿毫秒阈值去筛会把它们全过滤掉（1.7e9 < 1.7e12），
     * 表现就是「老数据回填不进去」。真正的窗口过滤在下面按毫秒统一做。
     */
    const floor = Math.min(sinceMs, Math.floor(sinceMs / 1000));
    rows = dbTable<WarmRow>({ raw }, "request_logs")
      .where({ ts: gte(floor) })
      .orderBy("ts")
      .limit(20000)
      .find();
  } catch {
    /* 老库缺列时宁可空着启动，也别把服务拖垮 */
    return 0;
  }

  let warmed = 0;
  for (const r of rows) {
    const at = r.ts < 1e12 ? r.ts * 1000 : r.ts;
    if (at < sinceMs) continue;
    /*
     * 鉴权失败 / 被认证风控拦下的请求不进「请求链路」。
     * 它们没有 key、没有出网 —— 放进去的话一次扫描就能把最近 60 条采样全占成
     * 「未认证」，真正要看的流量反而被挤掉。实时路径（dispatch）同样不记。
     */
    if (isAuthRejectedRow(r)) continue;
    warmed++;
    metrics.record({
      at,
      /* 和实时路径同一套 key 标签：网关令牌在请求日志里叫 gateway-token */
      key: r.api_key_name === "gateway-token" ? "网关令牌" : r.api_key_name || r.api_key_id || "未认证",
      account: r.account_label || r.account_id || "未分配",
      /* 上游模型名兜底：有些早期日志只记了 upstream_model，不兜底就成了「未知模型」 */
      model: r.model || r.upstream_model || "",
      status: Number(r.status ?? 0),
      tokensIn: Number(r.prompt_tokens ?? 0),
      tokensOut: Number(r.completion_tokens ?? 0),
      ms: Number(r.duration_ms ?? 0),
      forwarded: !!r.account_id,
      chain: []
    });
  }
  /* 返回真正进桶的条数 —— 查出来的行数会因为窗口过滤而偏大，日志里报那个数会误导 */
  return warmed;
}
