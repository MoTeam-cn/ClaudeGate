import axios from "axios";
import { reactive } from "vue";

/**
 * 控制台 API 客户端。
 *
 * 令牌只走 x-admin-token 头，不进 URL（URL 会进浏览器历史、Referer、服务端日志）。
 * 存的键沿用老面板的 cg_admin —— 换模板不用重新登录。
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

/* ===== 全局请求追踪 =====
 * 顶部进度条、右上角转圈图标都看这一份状态。
 * 放在这里而不是每个页面各记一份 —— 否则「同时有两个请求在飞」就数不清了。 */
export interface RequestState {
  /** 在途请求数 */
  pending: number;
  /** 本轮累计发出多少个（pending 归零时清空） */
  total: number;
  /** 最近一个请求的说明，用于 tooltip */
  label: string;
  /**
   * 累计失败次数，**只增不清**。
   *
   * 一开始写的是 "本轮是否出过错"，然后在 pending 归零时把它复位 ——
   * 结果顶层进度条永远读不到那个 true（复位发生在同一拍），红灯从来没亮过。
   * 改成单调计数：谁想判断「刚才是不是失败了」就自己记一个上次看到的值再比。
   */
  errorSeq: number;
  /** 最近一次请求耗时（毫秒） */
  lastMs: number;
}

export const requestState = reactive<RequestState>({
  pending: 0,
  total: 0,
  label: "",
  errorSeq: 0,
  lastMs: 0
});

const startedAt = new WeakMap<object, number>();

http.interceptors.request.use((cfg) => {
  const t = getToken();
  if (t) cfg.headers.set("x-admin-token", t);

  requestState.pending += 1;
  requestState.total += 1;
  requestState.label = (cfg.method ?? "get").toUpperCase() + " " + (cfg.url ?? "");
  startedAt.set(cfg, Date.now());
  return cfg;
});

function settle(cfg: object | undefined, failed: boolean): void {
  requestState.pending = Math.max(0, requestState.pending - 1);
  if (failed) requestState.errorSeq += 1;
  const t0 = cfg ? startedAt.get(cfg) : undefined;
  if (t0) requestState.lastMs = Date.now() - t0;
  /* 全部结束了才清空总数，否则并发的第二个请求会把计数抹掉 */
  if (requestState.pending === 0) requestState.total = 0;
}

http.interceptors.response.use(
  (r) => {
    settle(r.config as object, false);
    return r;
  },
  (err) => {
    settle(err?.config as object | undefined, true);
    if (err?.response?.status === 401) {
      clearToken();
      if (!location.hash.includes("/login")) location.hash = "#/login";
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
