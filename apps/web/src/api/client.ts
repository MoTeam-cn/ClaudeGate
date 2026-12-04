import axios from "axios";
import { reactive } from "vue";

/**
 * 控制台 API 客户端。
 *
 * ===== 登录态 =====
 * 不再有「把管理员密钥存 localStorage、每个请求塞进请求头」这回事。
 * 密钥只在登录时 POST 一次，服务端回一个 HttpOnly Cookie 票据；
 * 这里要做的只有三件：
 *   1. 同源请求自动带上 Cookie（axios 默认行为，不需要手动塞任何令牌）
 *   2. 改状态的方法带 x-cg-csrf 头（跨站表单设不了自定义头）
 *   3. 401 时通知路由把用户送回登录页
 */
export const http = axios.create({
  baseURL: "/api",
  timeout: 30000,
  /* 同源其实不需要，但把面板反代到另一个域名时（/api 走别的 host）这条就有用 */
  withCredentials: true
});

/* ===== 401 处理 =====
 * 不在这里直接跳转 —— client 不该知道路由长什么样（而且会和 router 循环依赖）。
 * 注册一个回调，由 router 那边决定怎么跳。 */
let unauthorizedHandler: (() => void) | null = null;

export function setUnauthorizedHandler(fn: (() => void) | null): void {
  unauthorizedHandler = fn;
}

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
   * 一开始写的是「本轮是否出过错」，然后在 pending 归零时复位 ——
   * 结果顶层进度条永远读不到那个 true，红灯从来没亮过。
   * 改成单调计数：谁要判断「刚才是不是失败了」就自己记上次看到的值。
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
  cfg.headers.set("x-cg-csrf", "1");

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

/**
 * 这个请求是不是「登录态探测」本身。
 *
 * 不能只比 config.url === "/session"：走 baseURL 时它是相对路径，
 * 但用绝对地址打（测试、跨域调试）就变成 http://host/api/session 了。
 * 统一取 pathname 再比。
 */
function isSessionProbe(rawUrl: string): boolean {
  let p = rawUrl;
  if (rawUrl.includes("://")) {
    try {
      p = new URL(rawUrl).pathname;
    } catch {
      p = rawUrl;
    }
  }
  return p === "/session" || p === "/api/session";
}

http.interceptors.response.use(
  (r) => {
    settle(r.config as object, false);
    return r;
  },
  (err) => {
    settle(err?.config as object | undefined, true);
    const status = err?.response?.status as number | undefined;
    /* /session 的 401 是「没登录」，由登录流程自己处理；
       在这儿再触发一次会把登录页自己踢走 */
    if (status === 401 && !isSessionProbe(String(err?.config?.url ?? ""))) unauthorizedHandler?.();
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
