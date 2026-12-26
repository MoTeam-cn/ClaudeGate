import { apiBasePath } from "./client";

/**
 * 请求签名（前端侧）。
 *
 * 地址只有一个是固定的：<面板路径>/_web/pre.js。它内部去取清单、再加载带
 * 「构建时间戳 + 内容 hash」的真实脚本地址 —— 换算法就换地址，旧地址 404。
 * 面板路径改了，这些地址全部跟着走（api 与静态资源都在 <PANEL_PATH>/ 下）。
 *
 * 前端不关心算法长什么样：脚本编译成字节码交给虚拟机执行（见后端 vm/），
 * 这里只负责「确保它装好了，然后按约定调用」。
 */
interface SignerFn {
  (ticket: string, method: string, path: string, ts: string, nonce: string, body: string):
    { sign: string; payload: string };
}

interface PreWindow extends Window {
  __cgSign?: SignerFn;
  __cgPreReady?: Promise<boolean>;
  __cgSignDebug?: unknown;
}

const w = (): PreWindow => window as unknown as PreWindow;

/** 面板前缀（带尾斜杠）：当前页面 pathname 就是它 */
function preBase(): string {
  const p = window.location.pathname || "/";
  return p.endsWith("/") ? p : p + "/";
}

let injecting: Promise<void> | null = null;

/** 注入 /_web/pre.js（一次）。它自己会挂 __cgPreReady */
function injectPre(): Promise<void> {
  if (w().__cgPreReady) return Promise.resolve();
  if (injecting) return injecting;
  injecting = new Promise<void>((resolve, reject) => {
    const el = document.createElement("script");
    el.src = preBase() + "_web/pre.js";
    el.async = true;
    el.onload = () => resolve();
    el.onerror = () => reject(new Error("pre.js 加载失败"));
    document.head.appendChild(el);
  }).finally(() => {
    injecting = null;
  });
  return injecting;
}

async function ensureSigner(): Promise<SignerFn> {
  const cur = w().__cgSign;
  if (typeof cur === "function") return cur;
  await injectPre();
  /* pre.js 把「找清单 + 加载脚本」包成一个 Promise，这里等它 */
  const ready = w().__cgPreReady;
  if (ready) {
    try {
      await ready;
    } catch (e) {
      /* 失败的 Promise 会一直挂在那儿，不清掉就再也等不到成功的了。
         清掉之后下一次调用会重新注入 pre.js 重试。 */
      delete w().__cgPreReady;
      throw e;
    }
  }
  const fn = w().__cgSign;
  if (typeof fn !== "function") throw new Error("签名脚本没有挂载 __cgSign");
  return fn;
}

function nonce(): string {
  const buf = new Uint8Array(16);
  crypto.getRandomValues(buf);
  return Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** 给一个请求算签名头 */
export async function signHeaders(
  ticket: string,
  method: string,
  url: string,
  body: string
): Promise<Record<string, string>> {
  const fn = await ensureSigner();
  /*
   * 只签 path，不带 query —— 与后端钩子的 req.raw.url.split("?")[0] 对齐。
   * 兜底补 /api 前缀：axios 的 baseURL 在拦截器阶段不一定已并进 cfg.url，
   * 缺前缀会签出一个永远对不上的串。
   */
  let path = url.split("?")[0] ?? "/";
  const base = apiBasePath();
  if (path !== base && !path.startsWith(base + "/")) path = base + (path.startsWith("/") ? "" : "/") + path;

  const ts = String(Math.floor(Date.now() / 1000));
  const n = nonce();
  const out = fn(ticket, method.toUpperCase(), path, ts, n, body);
  w().__cgSignDebug = { method: method.toUpperCase(), path, ts, nonce: n, payload: out.payload };
  return { "X-Sign": out.sign, "X-Timestamp": ts, "X-Nonce": n };
}

/**
 * 预热：把脚本准备好再放行后续请求。
 * 登录成功后立刻调一次，避免「跳转后第一个请求没带签名」。
 * 失败不抛 —— 真出问题时服务端会回明确错误，不该卡住登录流程。
 */
export async function warmSigner(): Promise<void> {
  try {
    await ensureSigner();
  } catch (e) {
    console.warn("[sign] 预热失败，稍后重试：", e);
  }
}

/** 登出后清掉，下次重新取清单与脚本 */
export function resetSigner(): void {
  const win = w();
  delete win.__cgSign;
  delete win.__cgPreReady;
}
