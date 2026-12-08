/**
 * 内存请求桶（不落库）。
 *
 * 面板概览需要 RPM/TPM 曲线与「每个请求走了哪个 key → 哪个账号」的链路，
 * 这些是短时高频数据，写 SQLite 反而浪费 —— 环形桶 + 最近 N 条链路即可。
 * 重启归零是有意为之：曲线看的是「现在」不是历史。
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
