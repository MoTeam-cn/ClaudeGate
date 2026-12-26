import axios from "axios";

/** 签名提供者由入口注入（main.ts）—— client.ts 不依赖签名实现，Node 单测才能只 import 它 */
export type SignProvider = (ticket: string, method: string, url: string, body: string) => Promise<Record<string, string>>;

let signProvider: SignProvider | null = null;
export function setSignProvider(fn: SignProvider | null): void {
  signProvider = fn;
}
import { reactive } from "vue";

/* 令牌存取：access（每请求带）+ refresh（换 access 用）。
   放在这里不拆文件 —— Node 单测直接跑本文件，拆出去要处理 .ts 后缀的分歧 */
const K_ACCESS = "cg_ticket";
const K_REFRESH = "cg_refresh";
const K_EXP = "cg_exp";
let accessMemo: string | null = null;
let refreshMemo: string | null = null;

/** 隐私模式下 localStorage 会抛，包一层 */
function ls(key: string): string {
  try {
    return localStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

function ss(key: string, value: string): void {
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch {
    /* 存不进去就只留内存那份 */
  }
}

export function getTicket(): string {
  if (accessMemo === null) accessMemo = ls(K_ACCESS);
  return accessMemo;
}

export function setTicket(token: string): void {
  accessMemo = token;
  ss(K_ACCESS, token);
}

/** 长票据，只在刷新时用 */
export function getRefresh(): string {
  if (refreshMemo === null) refreshMemo = ls(K_REFRESH);
  return refreshMemo;
}

/** access 过期时刻（秒）；0 = 未知 */
export function getExpiresAt(): number {
  const n = Number(ls(K_EXP));
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** 存一整组（登录 / 续期 / 刷新都走这个） */
export function saveSession(s: {
  token?: string;
  expiresAt?: number;
  refreshToken?: string;
}): void {
  if (s.token) setTicket(s.token);
  if (typeof s.expiresAt === "number" && s.expiresAt > 0) ss(K_EXP, String(s.expiresAt));
  if (s.refreshToken) {
    refreshMemo = s.refreshToken;
    ss(K_REFRESH, s.refreshToken);
  }
}

/** 丢掉内存缓存，下次读取走 localStorage —— 别的标签页可能刚换过票 */
export function reloadTokens(): void {
  accessMemo = null;
  refreshMemo = null;
}

/** 全清 */
export function clearTokens(): void {
  setTicket("");
  refreshMemo = "";
  ss(K_REFRESH, "");
  ss(K_EXP, "");
}

/**
 * 控制台 API 客户端。
 *
 * 鉴权：登录一次换两张票（access 2h / refresh 30d），之后每请求带 access；
 * 快过期时拦截器拿 refresh 静默换新，401 时也先换再重放原请求 —— 用户永远不用重登。
 * 不用 Cookie：面板常跑在 http 上，Secure Cookie 发不出去。
 */
/**
 * 控制台 API 的基址：跟着面板路径走。
 * 面板挂在 /x9k2m/ 时 API 就在 /x9k2m/api（hash 路由不参与 pathname，
 * 所以 location.pathname 就是面板前缀 —— 与 routerBase() 同一个来源）。
 */
export function apiBasePath(): string {
  if (typeof window === "undefined") return "/api";
  const p = window.location.pathname || "/";
  return (p.endsWith("/") ? p : p + "/") + "api";
}

export const http = axios.create({ baseURL: apiBasePath(), timeout: 30000 });

/* 统一信封 { code, data, msg, time, rid }：code 查词条，msg 兜底，rid 用于定位 */
export interface Envelope<T> {
  code: string;
  data: T | null;
  msg: string;
  time: number;
  rid: string;
}

/** 业务错误：视图层用 code 查 i18n */
export class ApiError extends Error {
  readonly code: string;
  /** 后端出的原话，只做兜底 */
  readonly msg: string;
  readonly rid: string;
  readonly status: number;

  constructor(code: string, msg: string, rid: string, status: number) {
    super(msg);
    this.name = "ApiError";
    this.code = code;
    this.msg = msg;
    this.rid = rid;
    this.status = status;
  }
}

/* 401 不直接跳转：client 不该知道路由（还会和 router 循环依赖），由外部注册回调 */
let unauthorizedHandler: (() => void) | null = null;

export function setUnauthorizedHandler(fn: (() => void) | null): void {
  unauthorizedHandler = fn;
}

/* 全局请求追踪：顶部进度条、右上角转圈都读这份 */
export interface RequestState {
  pending: number;
  total: number;
  label: string;
  /** 累计失败次数，只增不清 */
  errorSeq: number;
  lastMs: number;
}

export const requestState = reactive<RequestState>({ pending: 0, total: 0, label: "", errorSeq: 0, lastMs: 0 });

const startedAt = new WeakMap<object, number>();

/* 静默刷新实现在 api/refresh.ts（它要 import 本文件取令牌，放这会循环依赖），入口注入 */
export type Refresher = () => Promise<boolean>;
let refresher: Refresher | null = null;
export function setRefresher(fn: Refresher | null): void {
  refresher = fn;
}
const doRefresh = (): Promise<boolean> => (refresher ? refresher() : Promise.resolve(false));

/** 快过期了（<90 秒）就该提前换票 */
function expiringSoon(): boolean {
  const exp = getExpiresAt();
  if (!exp) return false;
  return exp * 1000 - Date.now() < 90_000;
}

http.interceptors.request.use(async (cfg) => {
  const url = String(cfg.url ?? "");
  const method = String(cfg.method ?? "get").toUpperCase();
  const skip = url.startsWith("/session");
  /* 提前换票：等它过期再换就会有一次注定失败的请求 */
  if (!skip && getRefresh() && expiringSoon()) await doRefresh();

  const ticket = getTicket();
  if (ticket) cfg.headers.set("Authorization", "Bearer " + ticket);

  /*
   * 服务端免签名的只有三个登录入口（与 apps/api/src/app.ts 的 preValidation 豁免表一致）：
   *   POST /session · GET /session/challenge · POST /session/refresh
   * 其余 /session 请求 —— GET /session（探活）与 DELETE /session（登出）——
   * 从 1.27.0 起不再免鉴权，也就要和别的接口一样带签名。
   * 之前这里用 skip（url.startsWith("/session")）把整段 /session 都跳过签名：
   * access 过期 → 探活 401 → 刷新成功 → 再探活时没带 X-Sign → 401 BAD_SIGNATURE（缺 X-Sign…）。
   */
  const pathOnly = url.split("?")[0] ?? "";
  const unsigned =
    pathOnly === "/session/challenge" ||
    pathOnly === "/session/refresh" ||
    (pathOnly === "/session" && method === "POST");

  /* 签名头 X-Sign / X-Timestamp / X-Nonce；没有票据（登录请求）时跳过。
     失败不阻断：SIGN_MODE=warn 时服务端照样放行，硬拦会把面板锁死。 */
  if (!unsigned && ticket && cfg.url && signProvider) {
    try {
      const body =
        cfg.data === undefined || cfg.data === null
          ? ""
          : typeof cfg.data === "string"
            ? cfg.data
            : JSON.stringify(cfg.data);
      /* 先自己序列化再交给 axios 发：签名覆盖「实际发出的字节」，
         transformRequest 与 JSON.stringify 一旦不同，bodyHash 就永远对不上 */
      if (body && cfg.data !== null && typeof cfg.data === "object") {
        cfg.data = body;
        cfg.headers.set("Content-Type", "application/json");
      }
      /* 后端签的是完整请求路径（含 /api 前缀）；signHeaders 内部会补齐 */
      const fullPath = (cfg.baseURL ?? "") + cfg.url;
      const h = await signProvider(ticket, cfg.method ?? "get", fullPath, body);
      for (const [k, v] of Object.entries(h)) cfg.headers.set(k, v);
    } catch (e) {
      /* 静默吞掉过一次，排查花了不少时间 —— 至少留一行日志 */
      console.warn("[sign] 签名失败，本次请求不带签名头：", e);
    }
  }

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
  if (!requestState.pending) requestState.total = 0;
}

/** 是不是登录/探活请求 —— 它们的 401 由登录流程自己处理 */
function isSessionProbe(rawUrl: string): boolean {
  let p = rawUrl;
  if (rawUrl.includes("://")) {
    try {
      p = new URL(rawUrl).pathname;
    } catch {
      p = rawUrl;
    }
  }
  return p === "/session" || p === "/api/session" || p.endsWith("/api/session") || p.endsWith("/api/session/challenge");
}

http.interceptors.response.use(
  (r) => {
    settle(r.config as object, false);
    /* 兼容旧服务端的滑动续期头 */
    const renewed = r.headers["x-cg-renew-token"];
    if (typeof renewed === "string" && renewed) setTicket(renewed);
    return r;
  },
  (err) => {
    settle(err?.config as object | undefined, true);
    const status = err?.response?.status as number | undefined;
    const url = String(err?.config?.url ?? "");
    const cfg = err?.config as (Record<string, unknown> & { __retried?: boolean }) | undefined;
    /* 401 先别登出：多半只是 access 过期。换一张再重放一次，刷新也失败才算掉线。
       __retried 防止「刷新成功但仍 401」时无限重放。 */
    if (status === 401 && !isSessionProbe(url) && cfg && !cfg.__retried) {
      cfg.__retried = true;
      return doRefresh().then((ok) => {
        if (ok) return http.request(cfg as never);
        setTicket("");
        clearTokens();
        unauthorizedHandler?.();
        return Promise.reject(err);
      });
    }
    if (status === 401 && !isSessionProbe(url)) {
      clearTokens();
      unauthorizedHandler?.();
    }
    return Promise.reject(err);
  }
);

/** 发请求并拆信封：非 OK 一律抛 ApiError，调用方只管 data 与 catch */
async function send<T>(fn: () => Promise<{ data: Envelope<T>; status: number }>): Promise<T> {
  let res: { data: Envelope<T>; status: number };
  try {
    res = await fn();
  } catch (e) {
    /* HTTP 层就失败了（401/403/500…），信封可能为空 */
    const ax = e as { response?: { status?: number; data?: Partial<Envelope<unknown>> } };
    const env = ax.response?.data;
    if (env && typeof env.code === "string") {
      throw new ApiError(env.code, env.msg ?? "", env.rid ?? "", ax.response?.status ?? 0);
    }
    throw e;
  }

  const env = res.data;
  if (env && typeof env.code === "string" && env.code !== "OK") {
    throw new ApiError(env.code, env.msg ?? "", env.rid ?? "", res.status);
  }
  return env.data as T;
}

export async function get<T>(url: string, params?: Record<string, unknown>): Promise<T> {
  return send<T>(() => http.get(url, { params }) as Promise<{ data: Envelope<T>; status: number }>);
}

export async function post<T>(url: string, body?: unknown, headers?: Record<string, string>): Promise<T> {
  return send<T>(() => http.post(url, body ?? {}, { headers }) as Promise<{ data: Envelope<T>; status: number }>);
}

export async function patch<T>(url: string, body?: unknown): Promise<T> {
  return send<T>(() => http.patch(url, body ?? {}) as Promise<{ data: Envelope<T>; status: number }>);
}

export async function del<T>(url: string): Promise<T> {
  return send<T>(() => http.delete(url) as Promise<{ data: Envelope<T>; status: number }>);
}

/** 后端原话，兜底用（正常路径应当走 i18n 词条） */
export function errText(e: unknown): string {
  if (e instanceof ApiError) return e.msg || e.code;
  const ax = e as { message?: string };
  return ax?.message ?? String(e);
}
