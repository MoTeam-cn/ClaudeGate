import axios from "axios";

/**
 * 控制台 API 客户端。
 *
 * 令牌只走 x-admin-token 头，不进 URL（URL 会进浏览器历史、Referer、服务端日志）。
 * 存的键沿用老面板的 cg_admin —— 换面板不用重新登录。
 */
export const TOKEN_KEY = "cg_admin";

export function getToken(): string {
  return localStorage.getItem(TOKEN_KEY) ?? "";
}

export function setToken(t: string): void {
  localStorage.setItem(TOKEN_KEY, t);
}

export function clearToken(): void {
  localStorage.removeItem(TOKEN_KEY);
}

export const http = axios.create({
  baseURL: "/api",
  timeout: 30000
});

http.interceptors.request.use((cfg) => {
  const t = getToken();
  if (t) cfg.headers.set("x-admin-token", t);
  return cfg;
});

http.interceptors.response.use(
  (r) => r,
  (err) => {
    if (err?.response?.status === 401) {
      clearToken();
      if (location.hash !== "#/login") location.hash = "#/login";
    }
    return Promise.reject(err);
  }
);

/** core 的处理器统一回 { ok: true, data: ... }，这里拆掉信封 */
export async function get<T>(url: string, params?: Record<string, unknown>): Promise<T> {
  const r = await http.get(url, { params });
  return (r.data as { data: T }).data;
}

export async function post<T>(url: string, body?: unknown): Promise<T> {
  const r = await http.post(url, body ?? {});
  return (r.data as { data: T }).data;
}

export async function patch<T>(url: string, body?: unknown): Promise<T> {
  const r = await http.patch(url, body ?? {});
  return (r.data as { data: T }).data;
}

export async function del<T>(url: string): Promise<T> {
  const r = await http.delete(url);
  return (r.data as { data: T }).data;
}

/**
 * 不走 data 信封的接口。
 * logs.requests / logs.runtime 是 { ok, rows, total } —— core 那两个处理器把结果
 * 摊在顶层而不是塞进 data，所以这里单独给一个原样返回的版本。
 */
export async function getRaw<T>(url: string, params?: Record<string, unknown>): Promise<T> {
  const r = await http.get(url, { params });
  return r.data as T;
}

/** 从 axios 错误里挖出后端那句人话 */
export function errText(e: unknown): string {
  const ax = e as { response?: { data?: { error?: { message?: string } } }; message?: string };
  return ax?.response?.data?.error?.message ?? ax?.message ?? String(e);
}
