import type { RateLimitObservation, UsageSnapshot } from "#core/types";

export interface ExhaustionVerdict {
  exhausted: boolean;
  /** 给人看的判定依据（中文，兜底用 —— 面板优先用 code 翻译） */
  reason: string;
  /** 结构化原因码：upstream_type / window_full / rate_limit_rejected / window_claim / window_probe */
  code?: string;
  /** code 的占位参数 */
  params?: Record<string, string | number>;
  /** 建议的恢复时刻（unix 秒） */
  resetAt: number | null;
}

/** 额度用尽的文案特征，取自客户端自身的错误分类表 */
const QUOTA_PHRASES: ReadonlyArray<readonly [string, string]> = [
  ["credit balance is too low", "余额不足（credit balance is too low）"],
  ["credit_balance_low", "余额不足（credit_balance_low）"],
  ["usage credits are required", "需要开启用量额度（usage credits are required）"],
  ["extra usage is required", "需要开启额外用量（extra usage is required）"],
  ["usage limit reached", "用量额度用尽（usage limit reached）"],
  ["reached your specified", "触达自定义用量上限（usage cap reached）"],
  ["out of credits", "额度耗尽（out of credits）"],
  ["insufficient credit", "额度不足（insufficient credit）"]
];

/** 客户端自己的错误分类：这些类型直接等价于「这个号今天不能用了」 */
const QUOTA_ERROR_TYPES = new Set(["billing_error"]);

/**
 * 封号上限。
 *
 * 只在**不知道是哪个窗口打满**时用来兜底试探（6 小时后再试一次）。
 * 一旦能确定打满的是哪个窗口，就按那个窗口自己的重置时刻封，别乱猜 ——
 * 7 天窗口打满却只封 6 小时，等于每 6 小时白撞一次上游、白记一次失败。
 */
const MAX_DISABLE_SEC = 6 * 3600;
/** 认得出窗口时，最长封到该窗口重置；再多也不封超过 7 天 */
const MAX_WINDOW_DISABLE_SEC = 7 * 24 * 3600;
const DEFAULT_DISABLE_SEC = 5 * 3600;
/** 用量到多少算「这个窗口打满了」 */
const FULL_PCT = 99.5;

/**
 * 百分比归一化。
 *
 * 上游这两处给的量纲不一致：响应头 unified-*-utilization 是 0-100，
 * /api/oauth/usage 老形状是 0-1 的小数，本地用量接口那条路又是 0-1。
 * 统一成 0-100 再比，免得「1」到底是 1% 还是 100% 全靠猜。
 */
function asPercent(v: number): number {
  return v <= 1 ? v * 100 : v;
}

/** 窗口 key → 人话。上游的 key 形如 five_hour / seven_day / seven_day_opus */
const WINDOW_LABELS: Record<string, string> = {
  five_hour: "5 小时窗口",
  seven_day: "7 天窗口",
  seven_day_opus: "7 天窗口（Opus）",
  seven_day_sonnet: "7 天窗口（Sonnet）",
  seven_day_oauth_apps: "7 天窗口（OAuth 应用）"
};

function windowLabel(key: string): string {
  if (WINDOW_LABELS[key]) return WINDOW_LABELS[key];
  if (key.startsWith("dim:")) return key.slice(4) + " 维度";
  return key;
}

/**
 * 上游用 representative-claim 头指名「当前真正约束住请求的是哪个窗口」。
 * 没有百分比的时候，这是唯一能确定窗口的线索。
 */
function claimWindowKey(claim: string | null): string | null {
  if (!claim) return null;
  const c = claim.trim().toLowerCase();
  if (!c) return null;
  if (c.startsWith("five_hour")) return "five_hour";
  if (c.startsWith("seven_day")) return c;
  return null;
}

/** 一个窗口的信号：百分比、重置时刻、是否被上游明确标成 rejected */
interface WindowSignal {
  key: string;
  pct: number | null;
  reset: number | null;
  rejected: boolean;
}

/**
 * 把「响应头」和「最近一次用量快照」合成一组窗口信号。
 *
 * 为什么要合并：429 的响应头经常只带 unified-status 和 reset，**不带利用率**，
 * 这时候只靠响应头根本判断不出是哪个窗口满了 —— 之前的实现就退化成「按最早重置试探」，
 * 于是 7 天窗口明明打满，却只封 5 小时，面板上写「重置 5 小时」，看着像 5 小时窗口的锅。
 * 而账号里通常存着上一次查到的用量（7 天 100%），拿它一补就清楚了。
 * 响应头的值优先，用量快照只补空缺。
 */
function collectWindows(rl: RateLimitObservation | null, usage: UsageSnapshot | null): WindowSignal[] {
  const map = new Map<string, WindowSignal>();

  const put = (key: string, pct: number | null, reset: number | null, rejected: boolean): void => {
    const cur = map.get(key) ?? { key, pct: null, reset: null, rejected: false };
    map.set(key, {
      key,
      pct: cur.pct ?? pct,
      reset: cur.reset ?? reset,
      rejected: cur.rejected || rejected
    });
  };

  if (rl) {
    put("five_hour", rl.fiveHourUtilization, rl.fiveHourReset, rl.fiveHourStatus === "rejected");
    put("seven_day", rl.sevenDayUtilization, rl.sevenDayReset, rl.sevenDayStatus === "rejected");
    for (const dim of Object.keys(rl.dimensions)) {
      const d = rl.dimensions[dim];
      const pct = d.limit !== null && d.limit > 0 && d.remaining !== null ? ((d.limit - d.remaining) / d.limit) * 100 : null;
      put("dim:" + dim, pct, d.reset, d.status === "rejected");
    }
  }

  const windows = usage?.windows ?? null;
  if (windows) {
    for (const key of Object.keys(windows)) {
      const w = windows[key];
      /* 用量快照里的 utilization 是 0-1 的小数（见 ratelimit.ts 里的说明），asPercent 会归一 */
      put(key, w.utilization === null || w.utilization === undefined ? null : w.utilization, w.resetsAt ?? null, w.status === "rejected");
    }
  }

  return [...map.values()];
}

/**
 * 判断一次上游失败是不是「账号额度耗尽」。
 *
 * 判据来自 Claude Code 自身的错误分类表：
 *   billing_error        -> usage limit reached
 *   credit_balance_low   -> 余额不足
 *   usage_cap_reached    -> 触达自定义上限
 * 以及 anthropic-ratelimit-unified-status 为 rejected 的 429。
 */
export function detectExhaustion(input: {
  status: number;
  errorType?: string | null;
  message?: string | null;
  rateLimit?: RateLimitObservation | null;
  /** 账号最近一次用量快照：响应头不带利用率时靠它认窗口 */
  usage?: UsageSnapshot | null;
  nowSec?: number;
}): ExhaustionVerdict {
  const now = input.nowSec ?? Math.floor(Date.now() / 1000);
  const msg = String(input.message ?? "").toLowerCase();
  const type = String(input.errorType ?? "");
  const rl = input.rateLimit ?? null;

  let hit: string | null = null;
  /*
   * 结构化原因：code + params 交给前端翻译，reason 只作兜底（日志、老的 API 消费方）。
   * 服务端不知道用户选的是哪国语言，硬拼中文进数据库就永远只能是中文。
   */
  let hitCode: string | null = null;
  let hitParams: Record<string, string | number> | null = null;

  if (type && QUOTA_ERROR_TYPES.has(type)) {
    hit = "错误类型 " + type + "（上游判定为用量上限）";
    hitCode = "upstream_type";
    hitParams = { type };
  }

  if (!hit) {
    for (const [phrase, label] of QUOTA_PHRASES) {
      if (msg.includes(phrase)) {
        hit = label;
        hitCode = "window_full";
        hitParams = { window: label };
        break;
      }
    }
  }

  if (!hit && input.status === 429 && rl?.unifiedStatus === "rejected") {
    hit = "上游限流头标记为 rejected（额度窗口已打满）";
    hitCode = "rate_limit_rejected";
  }

  if (!hit) return { exhausted: false, reason: "", resetAt: null };

  if (rl?.overageDisabledReason && rl.overageDisabledReason !== "unknown") {
    hit += "；溢出额度不可用：" + rl.overageDisabledReason;
  }

  /*
   * 决定封到什么时候。三条依据，从强到弱：
   *
   * 1. **谁被打满**：百分比 >= 99.5 或上游把这个窗口标成 rejected。
   *    取其中**最晚**的重置（打满的窗口里最后恢复的那个才是真正的约束）。
   * 2. **上游指名的约束窗口**（representative-claim）。没有百分比时的唯一线索。
   * 3. 什么都不知道：取最早的重置当试探点，封顶 6 小时，并在原因里老实说明。
   *
   * 之前只有第 1 条 + 第 3 条，而 429 的响应头经常**不带利用率**，
   * 于是就掉进第 3 条：7 天窗口打满却按 5 小时的重置封，面板写着「重置 5 小时」。
   */
  const signals = collectWindows(rl, input.usage ?? null);

  const pinned = signals.filter(
    (w) => (w.pct !== null && asPercent(w.pct) >= FULL_PCT) || w.rejected
  );
  const usable = pinned.filter((w) => w.reset !== null && (w.reset as number) > now);

  if (usable.length) {
    const latest = Math.max(...usable.map((w) => w.reset as number));
    const names = usable
      .map((w) => windowLabel(w.key) + (w.pct === null ? "" : " " + Math.round(asPercent(w.pct)) + "%"))
      .join("、");
    return {
      exhausted: true,
      reason: hit + "（" + names + " 已打满）",
      code: hitCode ?? "window_full",
      params: { ...(hitParams ?? {}), windows: names },
      resetAt: Math.min(latest, now + MAX_WINDOW_DISABLE_SEC)
    };
  }

  const claimKey = claimWindowKey(rl?.representativeClaim ?? null);
  const claimWin = claimKey ? signals.find((w) => w.key === claimKey) ?? null : null;
  if (claimWin && claimWin.reset !== null && claimWin.reset > now) {
    return {
      exhausted: true,
      reason: hit + "（上游把约束窗口标成了" + windowLabel(claimWin.key) + "）",
      code: hitCode ?? "window_claim",
      params: { ...(hitParams ?? {}), window: windowLabel(claimWin.key) },
      resetAt: Math.min(claimWin.reset, now + MAX_WINDOW_DISABLE_SEC)
    };
  }

  /* 认不出是哪个窗口 → 取最早的重置当试探点，并封顶 6 小时 */
  const candidates = signals
    .map((w) => w.reset)
    .filter((r): r is number => r !== null && r > now);
  const earliest = candidates.length ? Math.min(...candidates) : now + DEFAULT_DISABLE_SEC;

  return {
    exhausted: true,
    reason: hit + "（上游没给窗口利用率，按最早恢复的时刻试探）",
    code: hitCode ?? "window_probe",
    params: hitParams ?? undefined,
    resetAt: Math.min(earliest, now + MAX_DISABLE_SEC)
  };
}
