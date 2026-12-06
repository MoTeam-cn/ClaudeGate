import { ref } from "vue";

import { get } from "@/api/client";

/**
 * 概览数据做成共享的：顶栏的号池标签和概览页都要用同一份。
 *
 * 之前各页各取一次，切到概览会看到两处数字不一致（两次请求落在不同时刻）。
 * 现在**单飞**：同一时刻只发一个请求，共用同一份结果；8 秒内不重复拉。
 */
export interface PoolStat {
  total: number;
  active: number;
  cooling: number;
  exhausted: number;
  sticky: number;
  disabled: number;
  /** 注意后端字段叫 errored 不叫 error */
  errored: number;
  oauth: number;
  apikey: number;
  coolingList: Array<{ id: string; label: string; until: number }>;
  exhaustedList: Array<{ id: string; label: string; until: number; reason: string }>;
}

export interface TokenRefresh {
  enabled: boolean;
  intervalSec: number;
  leadSec: number;
  busy: boolean;
  lastRunAt: number | null;
  lastOkAt: number | null;
  lastError: string | null;
  lastScanned: number;
  lastRefreshed: number;
  lastFailed: number;
  totalRefreshed: number;
  totalFailed: number;
  requestPathRefreshes: number;
  nextRunAt: number | null;
}

export interface Overview {
  publicUrl: string;
  guardMode: string;
  stegoMode: string;
  reqIdInResponse: string;
  injectMissing: boolean;
  /** per-account：每号一个 device_id / shared：全池共用 */
  deviceIdMode: "per-account" | "shared";
  upstreamBase: string;
  pool: PoolStat;
  keys: number;
  stats: { totalRequests: number; blocked: number; errors: number; last24h: number; runtimeEntries: number };
  today: { requests: number; tokens: number };
  tokenRefresh: TokenRefresh;
  usageLoop: {
    enabled: boolean;
    intervalSec: number;
    busy: boolean;
    lastRunAt: number | null;
    lastOkAt: number | null;
    lastError: string | null;
    lastScanned: number;
    lastFailed: number;
    totalRuns: number;
    nextRunAt: number | null;
  };
  metrics: {
    minute: Array<{ at: number; requests: number; tokensIn: number; tokensOut: number; errors: number }>;
    tenSec: Array<{ at: number; requests: number; tokensIn: number; tokensOut: number; errors: number }>;
    traces: Array<{ at: number; key: string; account: string; model: string; status: number; tokensIn: number; tokensOut: number; ms: number; chain: string[] }>;
    rpm: number;
    tpm: number;
  };
}

const data = ref<Overview | null>(null);
const loading = ref(false);
const error = ref("");
const fetchedAt = ref(0);

let inflight: Promise<Overview | null> | null = null;

/** 多久算旧（毫秒）。切页回来时用，避免每点一次就多打一次接口 */
const STALE_MS = 8000;

export function useOverview() {
  async function refresh(force = false): Promise<Overview | null> {
    if (!force && data.value && Date.now() - fetchedAt.value < STALE_MS) return data.value;
    if (inflight) return inflight;

    loading.value = true;
    error.value = "";
    inflight = (async () => {
      try {
        const v = await get<Overview>("/overview");
        data.value = v;
        fetchedAt.value = Date.now();
        return v;
      } catch (e) {
        error.value = e instanceof Error ? e.message : String(e);
        return null;
      } finally {
        loading.value = false;
        inflight = null;
      }
    })();
    return inflight;
  }

  /** 退出登录时清掉：换个账号不该看到旧的号池数字 */
  function reset(): void {
    data.value = null;
    fetchedAt.value = 0;
    error.value = "";
  }

  return { data, loading, error, refresh, reset };
}
