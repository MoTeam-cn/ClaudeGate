import type { RateLimitObservation } from "#core/types";

export interface ExhaustionVerdict {
  exhausted: boolean;
  /** 给人看的判定依据 */
  reason: string;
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
  nowSec?: number;
}): ExhaustionVerdict {
  const now = input.nowSec ?? Math.floor(Date.now() / 1000);
  const msg = String(input.message ?? "").toLowerCase();
  const type = String(input.errorType ?? "");
  const rl = input.rateLimit ?? null;

  let hit: string | null = null;

  if (type && QUOTA_ERROR_TYPES.has(type)) {
    hit = "错误类型 " + type + "（上游判定为用量上限）";
  }

  if (!hit) {
    for (const [phrase, label] of QUOTA_PHRASES) {
      if (msg.includes(phrase)) {
        hit = label;
        break;
      }
    }
  }

  if (!hit && input.status === 429 && rl?.unifiedStatus === "rejected") {
    hit = "上游限流头标记为 rejected（额度窗口已打满）";
  }

  if (!hit) return { exhausted: false, reason: "", resetAt: null };

  if (rl?.overageDisabledReason && rl.overageDisabledReason !== "unknown") {
    hit += "；溢出额度不可用：" + rl.overageDisabledReason;
  }

  /*
   * 决定封到什么时候。
   *
   * 关键是**别把没打满的窗口当成依据**：7 天窗口 100%、5 小时窗口才 22% 时，
   * 拿 5 小时的重置时刻去封，等于 3 小时后放出来又立刻撞墙。
   *
   * 所以先看响应头里的百分比，把「确实打满」的窗口挑出来，
   * 取其中**最晚**的重置时刻（打满的窗口里最后恢复的那个才是真正的约束）。
   * 百分比读不到时退回到「所有窗口里最早的重置」—— 那时候只能靠试探。
   */
  const windows: Array<{ name: string; pct: number | null; reset: number | null }> = [
    { name: "5 小时窗口", pct: rl?.fiveHourUtilization ?? null, reset: rl?.fiveHourReset ?? null },
    { name: "7 天窗口", pct: rl?.sevenDayUtilization ?? null, reset: rl?.sevenDayReset ?? null }
  ];

  const full = windows.filter((w) => w.pct !== null && asPercent(w.pct) >= FULL_PCT);
  const usable = full.filter((w) => w.reset !== null && (w.reset as number) > now);

  if (usable.length) {
    const latest = Math.max(...usable.map((w) => w.reset as number));
    const names = usable.map((w) => w.name + " " + Math.round(asPercent(w.pct as number)) + "%").join("、");
    return {
      exhausted: true,
      reason: hit + "（" + names + " 已打满）",
      resetAt: Math.min(latest, now + MAX_WINDOW_DISABLE_SEC)
    };
  }

  /* 认不出是哪个窗口 → 取最早的重置当试探点，并封顶 6 小时 */
  const candidates: number[] = [];
  if (rl?.fiveHourReset && rl.fiveHourReset > now) candidates.push(rl.fiveHourReset);
  if (rl?.sevenDayReset && rl.sevenDayReset > now) candidates.push(rl.sevenDayReset);
  const earliest = candidates.length ? Math.min(...candidates) : now + DEFAULT_DISABLE_SEC;

  return { exhausted: true, reason: hit, resetAt: Math.min(earliest, now + MAX_DISABLE_SEC) };
}
