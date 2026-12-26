import { buildSignScript, type BuiltScript } from "./vm/build.ts";

/**
 * 下发给前端的签名脚本。
 *
 * 与 1.6.x 的区别：不再是「字符串表 + 明文 SHA-256 源码」，而是**编译成字节码**
 * 交给一台自带虚拟机执行（见 vm/）。指令流、常量池、操作码表全部运行时才成型。
 *
 * 路径也不再写死 /api/sign.js：改成 /api/preSign/<构建时间戳>/<内容 hash>.js，
 * 由 /_web/pre.js 先取清单再加载 —— 换算法即换 URL，旧 URL 直接 404，
 * 中间缓存与「记住地址」都自然失效。
 */
let built: BuiltScript | null = null;
let builtAt = 0;

/** 构建产物带 5 分钟内存缓存：面板每次冷启动都会来拿，没必要每次重编译 */
const TTL_MS = 5 * 60 * 1000;

export function signScript(): { code: string; hash: string; ts: number } {
  const now = Date.now();
  if (built === null || now - builtAt > TTL_MS) {
    built = buildSignScript();
    builtAt = now;
  }
  return { code: built.code, hash: built.hash, ts: Math.floor(builtAt / 1000) };
}

/** 清单：pre.js 靠它拿到当前脚本地址 */
export function signManifest(apiBase: string): { url: string; ts: number; hash: string; size: number } {
  const s = signScript();
  return {
    url: apiBase + "/preSign/" + s.ts + "/" + s.hash + ".js",
    ts: s.ts,
    hash: s.hash,
    size: s.code.length
  };
}

/** 路径里的 ts/hash 必须与当前产物一致，否则当作过期 */
export function matchesScript(ts: string, hash: string): boolean {
  const s = signScript();
  return String(s.ts) === ts && s.hash === hash;
}

export type { BuiltScript };
