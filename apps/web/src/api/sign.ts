/**
 * 请求签名（前端侧）。
 *
 * 算法不打包进前端：从 /api/sign.js 拉后端下发的脚本，eval 后取 window.__cgSign。
 * 好处是算法能改而不动前端发版（缓存 5 分钟），代价是每次冷启动多一个请求。
 *
 * 脚本里是纯 JS 的 SHA-256/HMAC —— 不依赖 crypto.subtle，因为面板常跑在
 * http://192.168.x.x，那里 secure context 不成立，WebCrypto 直接不存在。
 */
interface SignerFn {
  (ticket: string, method: string, path: string, ts: string, nonce: string, body: string):
    { sign: string; payload: string };
}

let signer: SignerFn | null = null;
let loading: Promise<SignerFn> | null = null;

function nonce(): string {
  /* 16 字节随机 + 时间戳，够避免同秒碰撞 */
  const buf = new Uint8Array(16);
  crypto.getRandomValues(buf);
  return Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
}

async function loadSigner(ticket: string): Promise<SignerFn> {
  if (signer) return signer;
  if (loading) return loading;
  loading = (async () => {
    const res = await fetch("/api/sign.js", { headers: { Authorization: "Bearer " + ticket } });
    if (!res.ok) throw new Error("签名脚本加载失败：HTTP " + res.status);
    const code = await res.text();
    /* eslint-disable-next-line no-new-func */
    new Function(code)();
    const fn = (window as unknown as { __cgSign?: SignerFn }).__cgSign;
    if (typeof fn !== "function") throw new Error("签名脚本没有挂载 __cgSign");
    signer = fn;
    return fn;
  })();
  try {
    return await loading;
  } finally {
    loading = null;
  }
}

/** 给一个请求算签名头；ticket 变了要重新拉脚本（脚本本身与票据无关，但接口要鉴权） */
export async function signHeaders(
  ticket: string,
  method: string,
  url: string,
  body: string
): Promise<Record<string, string>> {
  const fn = await loadSigner(ticket);
  /* 只签 path，不带 query —— 与后端钩子用的 req.raw.url.split("?")[0] 对齐。
     兜底补 /api 前缀：axios 的 baseURL 在拦截器阶段不一定已经并进 cfg.url，
     缺前缀会签出一个永远对不上的串（表现为 BAD_SIGNATURE 签名不匹配）。 */
  let path = url.split("?")[0] ?? "/";
  if (!path.startsWith("/api")) path = "/api" + (path.startsWith("/") ? "" : "/") + path;
  const ts = String(Math.floor(Date.now() / 1000));
  const n = nonce();
  const out = fn(ticket, method.toUpperCase(), path, ts, n, body);
  (window as unknown as { __cgSignDebug?: unknown }).__cgSignDebug = {
    method: method.toUpperCase(), path, ts, nonce: n, payload: out.payload
  };
  return { "X-Sign": out.sign, "X-Timestamp": ts, "X-Nonce": n };
}

/** 票据换过（重新登录）后让脚本重拉一次 */
export function resetSigner(): void {
  signer = null;
}
