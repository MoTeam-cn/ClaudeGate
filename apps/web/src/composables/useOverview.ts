import { ref } from "vue";

import { get } from "../api/client";

/**
 * 概览数据做成共享的：侧栏页脚和概览页都要用同一份。
 *
 * 之前各页各取一次，切到概览会看到侧栏和页面里的数字不一致（两次请求落在不同时刻）。
 * 现在**单飞**：同时只发一个请求，共用同一份结果。
 */
export interface PoolStat {
  total: number;
  active: number;
  cooling: number;
  exhausted: number;
  disabled: number;
  error: number;
}

export interface Overview {
  publicUrl: string;
  guardMode: string;
  stegoMode: string;
  injectMissing: boolean;
  upstreamBase: string;
  keys: number;
  pool: PoolStat;
  today: { requests: number; tokens: number };
  tokenRefresh: {
    enabled: boolean;
    intervalSec: number;
    leadSec: number;
    lastRunAt: number | null;
    lastRefreshed: number;
    lastFailed: number;
    lastError: string | null;
    requestPathRefreshes: number;
  };
}

const data = ref<Overview | null>(null);
const loading = ref(false);
const error = ref("");
/** 上次成功的时间；太旧就允许再拉一次 */
const fetchedAt = ref(0);

let inflight: Promise<Overview | null> | null = null;

/** 数据多旧算旧（毫秒）。切页回来时用，避免每次点都打一遍接口 */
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

  /** 退出登录时清掉，换个账号不该看到旧的号池数字 */
  function reset(): void {
    data.value = null;
    fetchedAt.value = 0;
    error.value = "";
  }

  return { data, loading, error, refresh, reset };
}
