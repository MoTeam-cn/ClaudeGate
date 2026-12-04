import { ref } from "vue";

import { http } from "./client";

/**
 * 登录态。
 *
 * 浏览器这边**没有令牌可存** —— 票据在 HttpOnly Cookie 里，JS 读不到。
 * 所以「是否已登录」这件事只能问服务端：GET /api/session 是 200 就说明票据还有效。
 *
 * authed 是个 ref，路由器守卫与界面都读它；checked 只用来避免每次导航都多打一次请求 ——
 * 真过期了请求会 401，client.ts 的回调会把它翻回 false 并送回登录页。
 */
export const authed = ref(false);
let checked = false;

export async function ensureSession(force = false): Promise<boolean> {
  if (!force && checked) return authed.value;
  try {
    await http.get("/session");
    authed.value = true;
  } catch {
    authed.value = false;
  }
  checked = true;
  return authed.value;
}

/** 唯一一次传管理员密钥的地方 */
export async function login(key: string): Promise<void> {
  await http.post("/session", { key });
  authed.value = true;
  checked = true;
}

export async function logout(): Promise<void> {
  try {
    await http.delete("/session");
  } catch {
    /* 票据可能已经过期了，照样把本地状态清掉 */
  }
  authed.value = false;
  checked = true;
}

/** 会话失效时把状态翻回去（由 client.ts 的 401 回调触发） */
export function markUnauthenticated(): void {
  authed.value = false;
  checked = true;
}
