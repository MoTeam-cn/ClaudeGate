import { computed, ref } from "vue";

import { del, get, getTicket, post, saveSession, setTicket, clearTokens } from "./client";
/** 登录成功后的清理钩子（入口注入：重置签名脚本缓存） */
let afterLogin: (() => void) | null = null;

export function setAfterLogin(fn: (() => void) | null): void {
  afterLogin = fn;
}

/**
 * 登录态。
 *
 * 票据存在 localStorage（见 token.ts 的取舍说明），请求靠 Authorization 头带出去。
 * 「是否已登录」以服务端为准：GET /api/session 能 200 才算数 ——
 * 本地有票据但服务端已经作废（登出 / 换密钥 / 过期）的情况必须识别出来。
 */
export const authed = ref(false);
/** 顶栏显示的版本号，登录接口顺带带回来 */
export const backendVersion = ref("");
/** 票据过期时刻（秒） */
export const expiresAt = ref(0);

export const hasTicket = computed(() => !!getTicket());

let checked = false;

export async function ensureSession(force = false): Promise<boolean> {
  if (!force && checked) return authed.value;
  if (!getTicket()) {
    authed.value = false;
    checked = true;
    return false;
  }
  try {
    const r = await get<{
      authed: boolean;
      renewed: boolean;
      token?: string;
      expiresAt: number;
      refreshToken?: string;
      version?: string;
    }>("/session");
    /* 续期时服务端会回一组新票据 */
    if (r.token) saveSession(r);
    authed.value = r.authed;
    expiresAt.value = r.expiresAt;
    if (r.version) backendVersion.value = r.version;
  } catch {
    authed.value = false;
  }
  checked = true;
  return authed.value;
}

/** 唯一一次传管理员密钥的地方 */
export async function login(key: string): Promise<void> {
  const r = await post<{
    token: string;
    expiresAt: number;
    refreshToken?: string;
    refreshExpiresAt?: number;
    version?: string;
  }>("/session", { key });
  saveSession(r);
  authed.value = true;
  expiresAt.value = r.expiresAt;
  if (r.version) backendVersion.value = r.version;
  checked = true;
  /* 票据就位之后再预热签名：顺序不能反，否则预热带的是旧票（或干脆没票） */
  afterLogin?.();
}

export async function logout(): Promise<void> {
  try {
    await del("/session");
  } catch {
    /* 票据可能已经过期了，照样把本地状态清掉 */
  }
  clearTokens();
  authed.value = false;
  checked = true;
}

/** 会话失效时把状态翻回去（由 client.ts 的 401 回调触发） */
export function markUnauthenticated(): void {
  clearTokens();
  authed.value = false;
  checked = true;
}
