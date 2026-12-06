import axios from "axios";

/**
 * 签名提供者由入口注入（main.ts）。这样 client.ts 本身不依赖签名实现 ——
 * Node 里跑的单测只 import 这个文件，不会把浏览器专属的签名脚本逻辑拉进来。
 */
export type SignProvider = (
  ticket: string,
  method: string,
  url: string,
  body: string
) => Promise<Record<string, string>>;

let signProvider: SignProvider | null = null;

export function setSignProvider(fn: SignProvider | null): void {
  signProvider = fn;
}
import { reactive } from "vue";

/*
 * 票据的本地存取就放在这个文件里，不单独拆模块。
 *
 * 拆出去过一版，结果 apps/web/test/tracker.test.ts 在 Node 里直接跑 client.ts，
 * 而 Node 的 ESM 解析器不吃无扩展名的相对 import（"../token" 找不到 "../token.ts"），
 * Vite 那边又不能用带 .ts 的写法。放一起就绕开了这个两边都不讨好的地方。
 * 存取只有十行，不值得为它引入构建期/运行时的分歧。
 */
const TICKET_KEY = "cg_ticket";

let ticketMemo: string | null = null;

/** 当前会话票据；没有就空串 */
export function getTicket(): string {
  if (ticketMemo === null) {
    try {
      ticketMemo = localStorage.getItem(TICKET_KEY) ?? "";
    } catch {
      /* 隐私模式下 localStorage 可能抛异常，当作没有票据 */
      ticketMemo = "";
    }
  }
  return ticketMemo;
}

export function setTicket(token: string): void {
  ticketMemo = token;
  try {
    if (token) localStorage.setItem(TICKET_KEY, token);
    else localStorage.removeItem(TICKET_KEY);
  } catch {
    /* 存不进去就只留内存里的这份，刷新要重登，可以接受 */
  }
}

/**
 * 控制台 API 客户端。
 *
 * ===== 鉴权 =====
 * 密钥只在登录时 POST 一次，服务端回一张 12 小时过期的票据；
 * 之后每个请求带 `Authorization: Bearer <票据>`。
 * 不用 Cookie —— 面板多半跑在 http 上，Secure Cookie 发不出去，
 * 反代改写 Host/Path 也容易把 Cookie 作用域配错（表现为「登录成功但一刷新又回登录页」）。
 */
export const http = axios.create({
  baseURL: "/api",
  timeout: 30000
});

/* ===== 后端统一的响应信封 =====
 *   { code, data, msg, time, rid }
 * code 是稳定的机器标识，前端拿它查自己的词条；msg 是后端按 Accept-Language 出的白话，
 * 只在没有对应词条时兜底。rid 是请求 id，出问题时让用户贴这个就能定位。 */
export interface Envelope<T> {
  code: string;
  data: T | null;
  msg: string;
  time: number;
  rid: string;
}

/** 业务错误。视图层用 code 查 i18n，msg 只做兜底 */
export class ApiError extends Error {
  readonly code: string;
  /** 后端按 Accept-Language 出的原话，只在没有对应词条时兜底 */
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

/* ===== 401 处理 =====
 * 不在这里直接跳转 —— client 不该知道路由长什么样（而且会和 router 循环依赖）。
 * 注册一个回调，由 router 那边决定怎么跳。 */
let unauthorizedHandler: (() => void) | null = null;

export function setUnauthorizedHandler(fn: (() => void) | null): void {
  unauthorizedHandler = fn;
}

/* ===== 全局请求追踪 =====
 * 顶部进度条、右上角转圈图标都看这一份状态。 */
export interface RequestState {
  pending: number;
  total: number;
  label: string;
  /** 累计失败次数，只增不清（谁要判断「刚才是不是失败了」就自己记上次的值） */
  errorSeq: number;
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

http.interceptors.request.use(async (cfg) => {
  const ticket = getTicket();
  if (ticket) cfg.headers.set("Authorization", "Bearer " + ticket);

  /*
   * 请求签名：X-Sign / X-Timestamp / X-Nonce。
   * 脚本从 /api/sign.js 拉（算法公开、票据是密钥、nonce 一次性）；
   * 票据都还没有的时候（登录请求）跳过 —— 那时也签不出来。
   * 签名失败不阻断请求：让服务端决定（SIGN_MODE=warn 时照样能过），
   * 否则脚本加载抖动会把整个面板锁死。
   */
  if (ticket && cfg.url && signProvider) {
    try {
      const body =
        cfg.data === undefined || cfg.data === null
          ? ""
          : typeof cfg.data === "string"
            ? cfg.data
            : JSON.stringify(cfg.data);
      /*
       * 把 body 固化下来：签名覆盖的是「实际发出去的字节」，所以先自己序列化，
       * 再让 axios 直接发这个字符串 —— 否则 axios 的 transformRequest 与这里的
       * JSON.stringify 万一对不上，后端算出的 bodyHash 就永远不一致。
       */
      if (body && cfg.data !== null && typeof cfg.data === "object") {
        cfg.data = body;
        cfg.headers.set("Content-Type", "application/json");
      }
      /* 后端签的是完整请求路径（含 /api 前缀）；signHeaders 内部会补齐 */
      const fullPath = (cfg.baseURL ?? "") + cfg.url;
      const h = await signProvider(ticket, cfg.method ?? "get", fullPath, body);
      for (const [k, v] of Object.entries(h)) cfg.headers.set(k, v);
    } catch (e) {
      /* 拿不到签名脚本就先不签；服务端会回 401 BAD_SIGNATURE 并说明原因。
         这里留一行日志 —— 静默吞掉过一次，排查花了不少时间。 */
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
  if (requestState.pending === 0) requestState.total = 0;
}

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
    /* 滑动续期：服务端快过期时会顺手发一张新的，这里悄悄换掉 */
    const renewed = r.headers["x-cg-renew-token"];
    if (typeof renewed === "string" && renewed) setTicket(renewed);
    return r;
  },
  (err) => {
    settle(err?.config as object | undefined, true);
    const status = err?.response?.status as number | undefined;
    /* /session 的 401 是「没登录」，由登录流程自己处理 */
    if (status === 401 && !isSessionProbe(String(err?.config?.url ?? ""))) {
      setTicket("");
      unauthorizedHandler?.();
    }
    return Promise.reject(err);
  }
);

/**
 * 发出请求并拆掉信封。
 * 非 OK 的 code 一律抛 ApiError —— 调用方只用处理「成功拿到 data」和「catch」两种。
 */
async function send<T>(fn: () => Promise<{ data: Envelope<T>; status: number }>): Promise<T> {
  let res: { data: Envelope<T>; status: number };
  try {
    res = await fn();
  } catch (e) {
    /* 走到这里说明 HTTP 层面就失败了（401/403/500…），信封可能是空的 */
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

export async function post<T>(url: string, body?: unknown): Promise<T> {
  return send<T>(() => http.post(url, body ?? {}) as Promise<{ data: Envelope<T>; status: number }>);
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
