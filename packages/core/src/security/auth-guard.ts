/**
 * 认证失败风控：给「猜 API Key」的请求限速。
 *
 * 1.25.0 的第一版是「封 IP，封禁期连 key 都不验」。放到 Docker 里立刻出问题：
 * 容器之间、以及宿主机端口映射进来的流量，来源 IP 全是 172.17.0.1 —— 一个扫描器
 * 试错 10 次就能把整个 IP 封掉，所有正常调用一起 429。
 *
 * 所以这一版的原则只有一条：**有效 key 永远直接放行，风控只作用于鉴权失败的请求**。
 *
 *   · 鉴权先做（dispatch 里 authenticate 在 authGuard 之前）。通过 → 直接往下走，
 *     风控根本不参与；所以它不可能影响任何正常调用。
 *   · 失败才计数：同一 IP 窗口内失败达到阈值 → 进入限速期。
 *   · 限速期内，**失败的**请求回 429 + retry-after，并加一段响应延迟
 *     （delayMs 起步，再犯翻倍，上限 2s）—— 把暴力尝试的速度压下来。
 *   · 再犯（24 小时内）限速时长翻倍，直到上限；安静 24 小时重新从第一档算。
 *   · **成功不重置失败计数**：共享出口 IP 下，正常流量如果会清空计数，攻击者的
 *     失败就永远攒不到阈值。
 *
 * 没有「全站熔断」：那会连有效 key 一起拦，和上面的原则冲突。
 * 状态只在内存里，重启清零。
 */
export interface AuthGuardConfig {
  enabled: boolean;
  /** 窗口内允许的失败次数；达到即进入限速期 */
  maxFails: number;
  /** 失败计数的滑动窗口（秒） */
  windowSec: number;
  /** 首次限速时长（秒） */
  blockSec: number;
  /** 限速时长上限（秒） */
  maxBlockSec: number;
  /** 限速期内每次失败额外延迟的毫秒数（0 = 不延迟）；再犯翻倍，上限 2000ms */
  delayMs: number;
}

export interface AuthGuardFailResult {
  /** 这次失败是否应回 429（踩线的那一次也算） */
  blocked: boolean;
  retryAfterSec: number;
  /** 当前窗口里的失败次数 */
  failures: number;
  /** 当前档位（第几次触发限速） */
  strikes: number;
  /** 这次响应前应延迟的毫秒数（0 = 不延迟） */
  delayMs: number;
  /** 是不是这一次失败触发了限速（false = 之前就已经在限速期里） */
  justBlocked: boolean;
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
  /** 正在限速期内的 IP（只影响它们的失败请求） */
  blocked: AuthGuardBlockView[];
  /** 被限速的失败请求累计次数（429 的条数） */
  blockedHits: number;
  /** 累计触发限速的次数 */
  blockedTotal: number;
  lastBlockedAt: number;
  config: AuthGuardConfig;
}

export interface AuthGuard {
  /** 记录一次认证失败；达到阈值时 blocked=true（这一次就该回 429） */
  fail(ip: string): AuthGuardFailResult;
  /** 手动解除一个 IP 的限速；返回它之前是否真在限速期里 */
  unblock(ip: string): boolean;
  /** 清空全部状态（解除所有限速 + 清失败计数） */
  clear(): void;
  snapshot(): AuthGuardSnapshot;
}

/** 最多记多少个 IP 的失败窗口；超了丢最早的那个（防伪造 IP 撑爆内存） */
const MAX_TRACKED_IPS = 5000;
/** 多久没再触发限速就重新从第一档算（毫秒） */
const STRIKE_WINDOW_MS = 24 * 3600 * 1000;
/** 失败延迟的硬上限（毫秒） */
const MAX_DELAY_MS = 2000;

const NOT_BLOCKED: AuthGuardFailResult = {
  blocked: false,
  retryAfterSec: 0,
  failures: 0,
  strikes: 0,
  delayMs: 0,
  justBlocked: false
};

function normIp(ip: string): string {
  const s = String(ip ?? "").trim();
  return s || "unknown";
}

/** 限速期内的失败延迟：delayMs → 2× → 4× …，封顶 2 秒 */
function delayFor(base: number, strikes: number): number {
  if (!(base > 0)) return 0;
  return Math.min(MAX_DELAY_MS, Math.round(base * Math.pow(2, Math.max(0, strikes - 1))));
}

export function createAuthGuard(readCfg: () => AuthGuardConfig, now: () => number = Date.now): AuthGuard {
  /** ip → 最近窗口内的失败时间戳（毫秒） */
  const failures = new Map<string, number[]>();
  /** ip → 当前限速期 */
  const blocks = new Map<string, { until: number; strikes: number; failures: number }>();
  /** ip → 连续触发限速的档位（用于翻倍），安静 24h 后作废 */
  const strikes = new Map<string, { count: number; lastAt: number }>();
  let blockedHits = 0;
  let blockedTotal = 0;
  let lastBlockedAt = 0;

  function pruneIps(): void {
    if (failures.size <= MAX_TRACKED_IPS) return;
    /* Map 按插入序迭代：删最早插入的，直到回到上限 */
    for (const k of failures.keys()) {
      if (failures.size <= MAX_TRACKED_IPS) break;
      failures.delete(k);
    }
  }

  function pruneStrikes(t: number): void {
    if (strikes.size <= MAX_TRACKED_IPS) return;
    for (const [k, v] of strikes) {
      if (strikes.size <= MAX_TRACKED_IPS) break;
      if (t - v.lastAt > STRIKE_WINDOW_MS) strikes.delete(k);
    }
  }

  return {
    fail(ip: string): AuthGuardFailResult {
      const c = readCfg();
      if (!c.enabled) return { ...NOT_BLOCKED };
      const t = now();
      const k = normIp(ip);

      /* 已经在限速期里：这一条失败直接 429 + 延迟（不改写限速期） */
      const b = blocks.get(k);
      if (b) {
        if (b.until > t) {
          blockedHits += 1;
          lastBlockedAt = t;
          return {
            blocked: true,
            retryAfterSec: Math.max(1, Math.ceil((b.until - t) / 1000)),
            failures: b.failures,
            strikes: b.strikes,
            delayMs: delayFor(c.delayMs, b.strikes),
            justBlocked: false
          };
        }
        blocks.delete(k);
      }

      const winMs = Math.max(1, c.windowSec) * 1000;
      const list = (failures.get(k) ?? []).filter((x) => x > t - winMs);
      list.push(t);
      failures.set(k, list);
      pruneIps();

      if (list.length >= c.maxFails) {
        const prev = strikes.get(k);
        const count = prev && t - prev.lastAt < STRIKE_WINDOW_MS ? prev.count + 1 : 1;
        strikes.set(k, { count, lastAt: t });
        pruneStrikes(t);
        const dur = Math.max(1, Math.min(c.maxBlockSec, c.blockSec * Math.pow(2, count - 1)));
        blocks.set(k, { until: t + dur * 1000, strikes: count, failures: list.length });
        failures.delete(k);
        blockedTotal += 1;
        blockedHits += 1;
        lastBlockedAt = t;
        return {
          blocked: true,
          retryAfterSec: dur,
          failures: list.length,
          strikes: count,
          delayMs: delayFor(c.delayMs, count),
          justBlocked: true
        };
      }
      return { blocked: false, retryAfterSec: 0, failures: list.length, strikes: 0, delayMs: 0, justBlocked: false };
    },

    unblock(ip: string): boolean {
      const k = normIp(ip);
      const had = blocks.delete(k);
      failures.delete(k);
      strikes.delete(k);
      return had;
    },

    clear(): void {
      blocks.clear();
      failures.clear();
      strikes.clear();
      blockedHits = 0;
      blockedTotal = 0;
      lastBlockedAt = 0;
    },

    snapshot(): AuthGuardSnapshot {
      const c = readCfg();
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
      return { enabled: c.enabled, blocked, blockedHits, blockedTotal, lastBlockedAt, config: { ...c } };
    }
  };
}
