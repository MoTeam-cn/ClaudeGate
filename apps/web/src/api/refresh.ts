import axios from "axios";

import { getRefresh, saveSession, type Envelope } from "./client";

/**
 * 静默刷新。
 *
 * access 只有 2 小时。过期前用 refresh 换一张新的，用户全程无感。
 * 单飞：并发请求共用同一次刷新 —— 十个请求同时换票等于自己打自己。
 *
 * 用裸 axios 而不是 `http` 实例：这条请求不该被拦截器加上旧票与签名
 * （refresh 票据本身就是凭证）。
 */
let inflight: Promise<boolean> | null = null;

export function refreshSession(): Promise<boolean> {
  if (inflight) return inflight;
  inflight = (async () => {
    const rt = getRefresh();
    if (!rt) return false;
    try {
      const res = await axios.post<Envelope<{ token: string; expiresAt: number; refreshToken?: string }>>(
        "/api/session/refresh",
        { refreshToken: rt },
        { timeout: 15000 }
      );
      const d = res.data?.data;
      if (!d?.token) return false;
      saveSession(d);
      return true;
    } catch {
      return false;
    }
  })().finally(() => {
    inflight = null;
  });
  return inflight;
}
