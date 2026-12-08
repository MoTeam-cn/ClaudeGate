import axios from "axios";

import { getRefresh, reloadTokens, saveSession, type Envelope } from "./client";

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

async function exchange(rt: string): Promise<boolean> {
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
}

export function refreshSession(): Promise<boolean> {
  if (inflight) return inflight;
  inflight = (async () => {
    const rt = getRefresh();
    if (!rt) return false;
    if (await exchange(rt)) return true;

    /*
     * 失败后重读一次 localStorage：refresh 是一次性的，另一个标签页可能刚用它
     * 换过新票并写回了存储。这时我们手里的还是旧的那张（第二次用必然 401），
     * 换成存储里的新票再试一次即可，用户不会感觉到掉线。
     */
    reloadTokens();
    const fresh = getRefresh();
    if (fresh && fresh !== rt) return exchange(fresh);
    return false;
  })().finally(() => {
    inflight = null;
  });
  return inflight;
}
