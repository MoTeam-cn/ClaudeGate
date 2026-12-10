/**
 * 额度后台轮询。
 *
 * 手动「查额度」只在你点按钮那一刻是对的 —— 5 小时窗口每分钟都在走，
 * 面板开半小时后再看就是半小时前的旧数字。这里定时把全部 oauth 号查一遍落库，
 * 让面板打开时看到的额度永远是最近的。
 *
 * 查额度是真实上游请求，默认 15 分钟一轮、可 env 关/调。
 */
import type { Account, AccountStore, Config, Logger } from "#core/types";
import type { UsageRefresh } from "#core/admin/types";
import { L } from "#core/i18n/log";

export interface UsageLoopState {
  enabled: boolean;
  intervalSec: number;
  busy: boolean;
  lastRunAt: number | null;
  lastOkAt: number | null;
  lastError: string | null;
  /** 最后一轮查了几个号、失败几个 */
  lastScanned: number;
  lastFailed: number;
  totalRuns: number;
  nextRunAt: number | null;
}

export interface UsageLoop {
  start(): void;
  stop(): void;
  state(): UsageLoopState;
  /** 手动触发一轮（面板「立即刷新」也可以走它） */
  sweep(): Promise<void>;
}

export function createUsageLoop(
  cfg: Config,
  log: Logger,
  accounts: AccountStore,
  refreshUsage: (acc: Account, timeoutMs?: number) => Promise<UsageRefresh>,
  /** 每查完一个号回调一次 —— 额度采样表靠它攒数据（折算成美元要两次快照相减） */
  onRefreshed?: (acc: Account) => void
): UsageLoop {
  let timer: NodeJS.Timeout | null = null;
  let busy = false;
  let lastRunAt: number | null = null;
  let lastOkAt: number | null = null;
  let lastError: string | null = null;
  let lastScanned = 0;
  let lastFailed = 0;
  let totalRuns = 0;

  const intervalSec = Math.max(60, cfg.usageRefreshIntervalSec);

  async function sweep(): Promise<void> {
    if (busy) return;
    busy = true;
    lastRunAt = Date.now();
    try {
      /*
       * 只有 oauth 号有可查的额度；Console Key 静态无窗口。
       * 禁用的号不查（彻底不管）；停用的号照查 —— 额度窗口是上游侧的消耗状态，
       * 停用期间照样在走时间，不查的话启用时看到的是几小时前的旧快照。
       */
      const targets = accounts.list().filter((a) => a.kind === "oauth" && a.status !== "disabled");
      let failed = 0;
      for (const acc of targets) {
        try {
          await refreshUsage(acc, 15000);
          onRefreshed?.(acc);
        } catch {
          failed++;
        }
      }
      lastScanned = targets.length;
      lastFailed = failed;
      lastOkAt = Date.now();
      lastError = null;
      totalRuns++;
      log.info(L("usage.sweepDone", { n: targets.length, failed }));
    } catch (e) {
      lastError = e instanceof Error ? e.message : String(e);
      log.warn(L("usage.sweepFailed", { error: lastError ?? "" }));
    } finally {
      busy = false;
      if (timer) {
        clearInterval(timer);
        timer = setInterval(() => void sweep(), intervalSec * 1000);
        (timer as unknown as { unref?: () => void }).unref?.();
      }
    }
  }

  return {
    start(): void {
      if (!cfg.usageAutoRefresh) {
        log.info(L("usage.loopOff"));
        return;
      }
      log.info(L("usage.loopOn", { sec: intervalSec }));
      /* 启动 30 秒后跑第一轮，错开令牌巡检 */
      timer = setTimeout(() => {
        void sweep();
        timer = setInterval(() => void sweep(), intervalSec * 1000);
        (timer as unknown as { unref?: () => void }).unref?.();
      }, 30 * 1000);
      (timer as unknown as { unref?: () => void }).unref?.();
    },
    stop(): void {
      if (timer) { clearInterval(timer); timer = null; }
    },
    state(): UsageLoopState {
      return {
        enabled: cfg.usageAutoRefresh,
        intervalSec,
        busy,
        lastRunAt,
        lastOkAt,
        lastError,
        lastScanned,
        lastFailed,
        totalRuns,
        nextRunAt: timer && lastOkAt ? lastOkAt + intervalSec * 1000 : null
      };
    },
    sweep
  };
}
