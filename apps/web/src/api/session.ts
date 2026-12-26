import { computed, ref } from "vue";

import { ApiError, del, get, getTicket, post, saveSession, setTicket, clearTokens } from "./client";
import { getRefresh } from "./client";
import { refreshSession } from "./refresh";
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

interface SessionProbe {
  authed: boolean;
  renewed: boolean;
  token?: string;
  expiresAt: number;
  refreshToken?: string;
  version?: string;
}

/** 打一次 GET /session，把票据与版本号收进来；失败抛出去交给调用方 */
async function probe(): Promise<SessionProbe> {
  const r = await get<SessionProbe>("/session");
  if (r.token) saveSession(r);
  expiresAt.value = r.expiresAt;
  if (r.version) backendVersion.value = r.version;
  return r;
}

/**
 * 判断「现在是不是登录状态」。
 *
 * ===== 这里以前有个大坑 =====
 *
 * 以前只做两件事：没票就直接判未登录；有票就探一次 /session，探不通也判未登录。
 * 于是 access（2 小时）一过期，第二天打开面板必然回登录页 —— 手里明明握着
 * 一张 30 天的 refresh 票，却从来不去用。用户的心智是「我就关了会儿电脑，
 * 为什么又要输密钥」。
 *
 * 现在的顺序：
 *   1. 没有 access 但有 refresh → 直接换票
 *   2. 探 /session 成功 → 已登录
 *   3. 探失败（access 过期是常态）→ 换票后再探一次
 *   4. 换不到票才算真的没登录（refresh 也过期 / 被登出 / 换了密钥）
 */
export async function ensureSession(force = false): Promise<boolean> {
  if (!force && checked) return authed.value;

  /* 连 access 都没有，但手上还有 refresh：别急着把人赶去登录页 */
  if (!getTicket() && !getRefresh()) {
    authed.value = false;
    checked = true;
    return false;
  }

  try {
    const r = await probe();
    authed.value = r.authed;
  } catch {
    /* access 过期是常态，不是「未登录」—— 先拿 refresh 换一张 */
    const renewed = await refreshSession();
    if (renewed) {
      try {
        const r = await probe();
        authed.value = r.authed;
      } catch {
        authed.value = false;
      }
    } else {
      authed.value = false;
    }
  }
  checked = true;
  return authed.value;
}

/**
 * 唯一一次传管理员密钥的地方。
 *
 * 登录前必须先 GET /session/challenge 拿两样握手凭证：
 *   · csrf      → X-CSRF-Token 请求头
 *   · challenge → body.challenge（服务端同时把它写进 HttpOnly Cookie，双提交）
 * 缺凭证直接 403 LOGIN_CHALLENGE。挑战 120 秒过期、用一次即废；
 * 页面开久了才点登录导致过期的话，自动换一张重试一次。
 */
export async function login(key: string): Promise<void> {
  type Issued = {
    token: string;
    expiresAt: number;
    refreshToken?: string;
    refreshExpiresAt?: number;
    version?: string;
  };
  let r: Issued | null = null;
  for (let attempt = 0; attempt < 2 && !r; attempt++) {
    const ch = await get<{ csrf: string; challenge: string }>("/session/challenge");
    try {
      r = await post<Issued>("/session", { key, challenge: ch.challenge }, { "X-CSRF-Token": ch.csrf });
    } catch (e) {
      /* challenge 过期 / 已被用过：换一张再试一次，第二次仍失败就原样抛 */
      if (attempt === 0 && e instanceof ApiError && e.code === "LOGIN_CHALLENGE") continue;
      throw e;
    }
  }
  if (!r) throw new Error("login: no response");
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
