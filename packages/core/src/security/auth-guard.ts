/**
 * 认证风控：挡住对 API Key 的暴力尝试。
 *
 * 现状（改之前）：`/v1/*` 的鉴权失败只是回 401，**没有任何次数限制**。
 * 一个扫描器拿一堆错 key 打过来，日志、指标、请求链路里全是「未认证」，
 * 而且它可以一直试下去。
 *
 * 规则：
 *   · 同一来源 IP 在窗口内认证失败达到阈值 → 封禁一段时间
 *   · 封禁期间直接 429，**不校验 key** —— 否则「错 key 429、对 key 200」
 *     仍然是一个可以逐个试出来的 oracle
 *   · 再次触发时封禁时长翻倍，直到上限；安静一段时间后重新从第一档算
 *   · 全站窗口内失败总数超过阈值 → 全站熔断一小段时间（防换 IP 的分布式爆破）
 *
 * 状态只在内存里：重启清零。重启后攻击者可以再来一轮，但每轮也得先烧掉
 * 一个窗口的失败额度 —— 不落库换来的是零写入、零锁竞争，这是请求热路径。
 */
export interface AuthGuardConfig {
  enabled: boolean;
  /** 窗口内允许的失败次数；达到即封 */
  maxFails: number;
  /** 失败计数的滑动窗口（秒） */
  windowSec: number;
  /** 首次封禁时长（秒） */
  blockSec: number;
  /** 封禁时长上限（秒） */
  maxBlockSec: number;
  /** 全站窗口内失败总数阈值；<=0 关闭熔断 */
  globalFails: number;
  /** 全站窗口（秒） */
  globalWindowSec: number;
  /** 全站熔断时长（秒） */
  globalBlockSec: number;
}

export type AuthGuardScope = "ip" | "global";

export interface AuthGuardVerdict {
  blocked: boolean;
  retryAfterSec: number;
  scope?: AuthGuardScope;
}

export interface AuthGuardFailResult extends AuthGuardVerdict {
  /** 这个 IP 在当前窗口里累计失败了几次 */
  failures: number;
}

export interface AuthGuardBlockView {
  ip: string;
  until: number;
  retryAfterSec: number;
  failures: number;
  strikes: number;
}

export interface AuthGuardSnapshot {
  enabled: boolean;
  blocked: AuthGuardBlockView[];
  /** 全站熔断的到期时刻（毫秒）；0 = 没在熔断 */
  globalUntil: number;
  globalRetryAfterSec: number;
  /** 最近一个全站窗口内的失败次数 */
  windowFailures: number;
  /** 被风控拦下的请求累计次数 */
  blockedHits: number;
  /** 累计触发封禁（含全站熔断）的次数 */
  blockedTotal: number;
  lastBlockedAt: number;
  config: AuthGuardConfig;
}

export interface AuthGuard {
  /** 这个 IP 现在是否被封（只读判定；命中会累加 blockedHits） */
  check(ip: string): AuthGuardVerdict;
  /** 记录一次认证失败；达到阈值时返回 blocked=true（这一次就该回 429） */
  fail(ip: string): AuthGuardFailResult;
  /** 认证成功：清掉这个 IP 的失败窗口（已生效的封禁不受影响，被封的请求走不到这里） */
  succeed(ip: string): void;
  /** 手动解封一个 IP；返回它之前是否真被封着 */
  unblock(ip: string): boolean;
  /** 清空全部状态（解封所有 + 清失败计数） */
  clear(): void;
  snapshot(): AuthGuardSnapshot;
}

/** 最多记多少个 IP 的失败窗口；超了丢最早的那个（防伪造 IP 撑爆内存） */
const MAX_TRACKED_IPS = 5000;
/** 多久没再触发封禁就重新从第一档算（毫秒） */
const STRIKE_WINDOW_MS = 24 * 3600 * 1000;

const ALLOW: AuthGuardVerdict = { blocked: false, retryAfterSec: 0 };

function normIp(ip: string): string {
  const s = String(ip ?? "").trim();
  return s || "unknown";
}

export function createAuthGuard(readCfg: () => AuthGuardConfig, now: () => number = Date.now): AuthGuard {
  /** ip → 最近窗口内的失败时间戳（毫秒） */
  const failures = new Map<string, number[]>();
  /** ip → 当前封禁信息 */
  const blocks = new Map<string, { until: number; strikes: number; failures: number }>();
  /** ip → 连续触发封禁的档位（用于翻倍），安静 24h 后作废 */
  const strikes = new Map<string, { count: number; lastAt: number }>();
  let globalFails: number[] = [];
  let globalUntil = 0;
  let blockedHits = 0;
  let blockedTotal = 0;
  let lastBlockedAt = 0;

  function pruneIps(t: number): void {
    if (failures.size <= MAX_TRACKED_IPS) return;
    /* Map 按插入序迭代：删最早插入的，直到回到上限 */
    for (const k of failures.keys()) {
      if (failures.size <= MAX_TRACKED_IPS) break;
      failures.delete(k);
    }
    void t;
  }

  function cfg(): AuthGuardConfig {
    return readCfg();
  }

  return {
    check(ip: string): AuthGuardVerdict {
      const c = cfg();
      if (!c.enabled) return ALLOW;
      const t = now();
      const k = normIp(ip);
      if (globalUntil > t) {
        blockedHits += 1;
        lastBlockedAt = t;
        return { blocked: true, retryAfterSec: Math.max(1, Math.ceil((globalUntil - t) / 1000)), scope: "global" };
      }
      const b = blocks.get(k);
      if (b && b.until > t) {
        blockedHits += 1;
        lastBlockedAt = t;
        return { blocked: true, retryAfterSec: Math.max(1, Math.ceil((b.until - t) / 1000)), scope: "ip" };
      }
      return ALLOW;
    },

    fail(ip: string): AuthGuardFailResult {
      const c = cfg();
      if (!c.enabled) return { blocked: false, retryAfterSec: 0, failures: 0 };
      const t = now();
      const k = normIp(ip);
      const winMs = Math.max(1, c.windowSec) * 1000;
      const list = (failures.get(k) ?? []).filter((x) => x > t - winMs);
      list.push(t);
      failures.set(k, list);
      pruneIps(t);

      /* 全站熔断：窗口内失败总数过线 → 接下来一小段时间谁都不放（429） */
      if (c.globalFails > 0) {
        const gw = Math.max(1, c.globalWindowSec) * 1000;
        globalFails = globalFails.filter((x) => x > t - gw);
        globalFails.push(t);
        if (globalFails.length >= c.globalFails) {
          const dur = Math.max(1, c.globalBlockSec);
          globalUntil = t + dur * 1000;
          globalFails = [];
          blockedTotal += 1;
          lastBlockedAt = t;
          return { blocked: true, retryAfterSec: dur, failures: list.length, scope: "global" };
        }
      }

      if (list.length >= c.maxFails) {
        const prev = strikes.get(k);
        const count = prev && t - prev.lastAt < STRIKE_WINDOW_MS ? prev.count + 1 : 1;
        strikes.set(k, { count, lastAt: t });
        const dur = Math.max(1, Math.min(c.maxBlockSec, c.blockSec * Math.pow(2, count - 1)));
        blocks.set(k, { until: t + dur * 1000, strikes: count, failures: list.length });
        failures.delete(k);
        blockedTotal += 1;
        lastBlockedAt = t;
        return { blocked: true, retryAfterSec: dur, failures: list.length, scope: "ip" };
      }
      return { blocked: false, retryAfterSec: 0, failures: list.length };
    },

    succeed(ip: string): void {
      failures.delete(normIp(ip));
    },

    unblock(ip: string): boolean {
      const k = normIp(ip);
      const had = blocks.delete(k);
      failures.delete(k);
      return had;
    },

    clear(): void {
      blocks.clear();
      failures.clear();
      strikes.clear();
      globalFails = [];
      globalUntil = 0;
    },

    snapshot(): AuthGuardSnapshot {
      const c = cfg();
      const t = now();
      const blocked: AuthGuardBlockView[] = [];
      for (const [ip, b] of blocks) {
        if (b.until <= t) {
          blocks.delete(ip);
          continue;
        }
        blocked.push({
          ip,
          until: b.until,
          retryAfterSec: Math.max(1, Math.ceil((b.until - t) / 1000)),
          failures: b.failures,
          strikes: b.strikes
        });
      }
      blocked.sort((a, b) => b.until - a.until);
      const gw = Math.max(1, c.globalWindowSec) * 1000;
      return {
        enabled: c.enabled,
        blocked,
        globalUntil: globalUntil > t ? globalUntil : 0,
        globalRetryAfterSec: globalUntil > t ? Math.max(1, Math.ceil((globalUntil - t) / 1000)) : 0,
        windowFailures: globalFails.filter((x) => x > t - gw).length,
        blockedHits,
        blockedTotal,
        lastBlockedAt,
        config: { ...c }
      };
    }
  };
}
