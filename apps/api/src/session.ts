import crypto from "node:crypto";

import type { FastifyRequest } from "fastify";

/**
 * 控制台登录态。
 *
 * ===== 为什么是独立请求头，而不是 Cookie =====
 *
 * Cookie 那条路在一个本地网关上是真的别扭：
 *   · 面板常常挂在 http 上（127.0.0.1 或内网 IP），带 Secure 的 Cookie 根本发不出去；
 *     不带 Secure 又等于把「明文环境也能用」写成默认
 *   · 反代如果改写了 Host / Path，Cookie 的 Path 作用域很容易配错，
 *     表现出来就是「登录成功但一刷新又回登录页」
 *   · SameSite=Strict 在跨端口 / 跨子域场景下会拦掉自己，调试时非常费解
 *
 * 所以改成：登录换一张**短期票据**，之后每个请求带 `Authorization: Bearer <票据>`。
 * 同时兼容 `x-cg-token` 头（有些老客户端/反代不爱动 Authorization）。
 *
 * 仍然保留的关键性质：
 *   · 票据不是密钥本身 —— 它是 HMAC 签出来的派生值，改不了、也推不出密钥
 *   · access 2 小时过期，剩不到 20 分钟自动续期（滑动窗口）
 *   · 票据里带会话「代次」，登出/换密钥就把代次 +1，**所有**旧票据立刻作废；
 *     不然只清客户端手里的那一份，被拷走的副本在过期前照样能用
 *   · 签名密钥是网关的 data/secret，删掉它重启等于全清
 *
 * 代价说清楚：票据存在浏览器 localStorage 里，理论上 XSS 能读走。
 * 但它只有 12 小时、只代表「这个浏览器登录过」，不是能重置别人密钥的主密钥；
 * 真出事，在面板点一次退出登录就能让它在服务端失效。
 */

const PREFIX = "p1";
const PREFIX_REFRESH = "r1";
/**
 * 双票据：
 *   · access（2 小时）—— 每个请求带着走，短，被偷了窗口也小
 *   · refresh（30 天）—— 只在换 access 时用一次，平时不出现在请求里
 * 面板里用户「永远不用重新登录」，靠的是前端在 access 快过期时静默换新的，
 * 而不是把 access 的有效期拉长。
 */
const TTL_SEC = 2 * 3600;
const REFRESH_TTL_SEC = 30 * 24 * 3600;
/** 剩不到这么久就续期，避免用户用着用着被踢 */
const RENEW_BEFORE_SEC = 20 * 60;

/** 票据走这两个头，Authorization 优先 */
const HEADER_AUTH = "authorization";
const HEADER_TOKEN = "x-cg-token";

interface Payload {
  v: number;
  sub: string;
  iat: number;
  exp: number;
  /** 会话代次；服务端 +1 就让所有旧票据作废 */
  gen: number;
  /** access / refresh；老票据没有这个字段，按 access 处理 */
  typ?: "access" | "refresh";
  /** 随机串：同一秒签两张票也不会撞成一样的（否则「换票」等于没换） */
  n?: string;
}

export interface Issued {
  token: string;
  /** 过期时刻（秒） */
  expiresAt: number;
  /** 用来换新 access 的长票据 */
  refreshToken: string;
  refreshExpiresAt: number;
}

/** 代次存在 settings 里，删掉 data/ 目录等于全清 */
export interface SessionStore {
  gen(): number;
  bump(): number;
  /** 当前唯一有效的 refresh 的 jti（空串 = 没有） */
  refreshJti(): string;
  /** 换成新的 jti（登记新 refresh 时用） */
  setRefreshJti(jti: string): void;
  /**
   * 一次性消费：jti 与登记的一致就把它清掉并返回 true，否则 false。
   * 单进程内是同步的，不存在竞态 —— 这就是「refresh 只能用一次」的落点。
   */
  consumeRefreshJti(jti: string): boolean;
}

export function createSettingsSessionStore(settings: {
  get(key: string, fallback?: string): string | undefined;
  set(key: string, value: string): void;
}): SessionStore {
  const KEY = "sessionGen";
  const JTI = "sessionRefreshJti";
  const read = (): number => {
    const raw = Number(settings.get(KEY, "1") ?? "1");
    return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 1;
  };
  return {
    gen: read,
    bump(): number {
      const next = read() + 1;
      settings.set(KEY, String(next));
      return next;
    },
    refreshJti(): string {
      return settings.get(JTI, "") ?? "";
    },
    setRefreshJti(jti: string): void {
      settings.set(JTI, jti);
    },
    consumeRefreshJti(jti: string): boolean {
      const current = settings.get(JTI, "") ?? "";
      if (!jti || !current || current !== jti) return false;
      settings.set(JTI, "");
      return true;
    }
  };
}

export interface Sessions {
  /** 发一组新票（access + refresh），并让之前的 refresh 失效 */
  issue(): Issued;
  /** 只续 access，不动 refresh —— 多标签页共用一个 refresh 时不会互相踢 */
  renewAccess(): { token: string; expiresAt: number };
  /** 这个请求带的有效票据（没有就 null），顺便拿到过期时刻 */
  read(req: FastifyRequest): Payload | null;
  /** 票据还有效吗 */
  verify(req: FastifyRequest): boolean;
  /** 票据快到期了吗（该续期） */
  shouldRenew(req: FastifyRequest): boolean;
  /** 用 refresh 换一组新票据；无效就 null */
  refresh(raw: string): Issued | null;
  /**
   * 这张 refresh 票签名/代次/有效期都对，只是已被消费（多标签页抢票）。
   * 调用方可以据此改用 access 兜底，而不是直接把用户踢下线。
   */
  staleRefresh(raw: string): boolean;
  /** 让**所有**已发出的票据立刻作废 */
  revokeAll(): void;
}

function b64url(buf: Buffer): string {
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromB64url(s: string): Buffer {
  return Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64");
}

function sign(secret: string, body: string): string {
  return b64url(crypto.createHmac("sha256", secret).update(body).digest());
}

function nowSec(): number {
  return Math.floor(Date.now() / 1000);
}

/** 从请求里把票据抠出来：Authorization: Bearer xxx 优先，其次 x-cg-token */
export function tokenFrom(req: FastifyRequest): string {
  const auth = req.headers[HEADER_AUTH];
  if (typeof auth === "string") {
    const m = /^Bearer\s+(\S+)$/i.exec(auth.trim());
    if (m && m[1]) return m[1];
  }
  const direct = req.headers[HEADER_TOKEN];
  if (typeof direct === "string" && direct.trim()) return direct.trim();
  return "";
}

export function createSessions(secret: string, store: SessionStore): Sessions {
  if (!secret) {
    /* createStore 一定会填这个值；空着跑到这里说明启动顺序被改坏了，宁可不发票据 */
    throw new Error("会话签名密钥为空，无法签发控制台票据");
  }

  const key = "cg-session" + String.fromCharCode(0) + secret;

  function mint(prefix: string, typ: "access" | "refresh", ttl: number): { token: string; exp: number; jti: string } {
    const iat = nowSec();
    const exp = iat + ttl;
    const payload: Payload = {
      v: 1,
      sub: "admin",
      iat,
      exp,
      gen: store.gen(),
      typ,
      n: crypto.randomBytes(9).toString("base64url")
    };
    const body = b64url(Buffer.from(JSON.stringify(payload), "utf8"));
    return { token: prefix + "." + body + "." + sign(key, body), exp, jti: payload.n! };
  }

  /** 发一组新票，并把 refresh 的 jti 登记为「当前唯一有效」 */
  function issue(): Issued {
    const a = mint(PREFIX, "access", TTL_SEC);
    const r = mint(PREFIX_REFRESH, "refresh", REFRESH_TTL_SEC);
    store.setRefreshJti(r.jti);
    return {
      token: a.token,
      expiresAt: a.exp,
      refreshToken: r.token,
      refreshExpiresAt: r.exp
    };
  }

  /** 解析 + 验签 + 验代次 + 验类型 */
  function parse(raw: string, typ: "access" | "refresh"): Payload | null {
    if (!raw) return null;
    const parts = raw.split(".");
    if (parts.length !== 3) return null;
    const wantPrefix = typ === "access" ? PREFIX : PREFIX_REFRESH;
    if (parts[0] !== wantPrefix) return null;

    const body = parts[1] ?? "";
    const want = sign(key, body);
    const got = parts[2] ?? "";
    if (got.length !== want.length) return null;
    if (!crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want))) return null;

    try {
      const p = JSON.parse(fromB64url(body).toString("utf8")) as Payload;
      if (p.v !== 1 || typeof p.exp !== "number" || typeof p.sub !== "string") return null;
      if (p.exp <= nowSec()) return null;
      /* 代次对不上 = 这一波会话已经被登出作废了 */
      if (p.gen !== store.gen()) return null;
      /* 老票据没有 typ；只有 refresh 需要严格匹配 */
      if (typ === "refresh" && p.typ !== "refresh") return null;
      return p;
    } catch {
      return null;
    }
  }

  /**
   * 用 refresh 换一组新票 —— **旧 refresh 当场作废**。
   *
   * 做法是「登记唯一 jti」：登录时把 refresh 的 jti 写进 settings，
   * 换票时比对并立刻清空，再登记新票的 jti。于是同一张 refresh 第二次来
   * 就对不上了。不这么做的话 refresh 成了 30 天可无限重放的长期凭证 ——
   * 一次泄露等于永久后门。
   */
  function refresh(raw: string): Issued | null {
    const p = parse(raw, "refresh");
    if (!p) return null;
    if (!store.consumeRefreshJti(p.n ?? "")) return null;
    return issue();
  }

  /**
   * 这张 refresh 票本身是真的（签名对、代次对、没过期），只是 jti 已经被用掉了。
   *
   * 这是多标签页抢票的典型状态：A 标签先换新票（jti 轮换），B 标签手里的那张
   * 就变成「真票但已被消费」。这时候直接 401 会把一个**还带着有效 access 的会话**
   * 踢下线 —— 用户看到的就是莫名其妙的「会话已过期」。
   * 调用方拿到 true 就可以退而用 access 票兜底，见 routes/session.ts。
   */
  function staleRefresh(raw: string): boolean {
    return parse(raw, "refresh") !== null;
  }

  function read(req: FastifyRequest): Payload | null {
    return parse(tokenFrom(req), "access");
  }

  function verify(req: FastifyRequest): boolean {
    return read(req) !== null;
  }

  function shouldRenew(req: FastifyRequest): boolean {
    const p = read(req);
    if (!p) return false;
    return p.exp - nowSec() < RENEW_BEFORE_SEC;
  }

  function revokeAll(): void {
    store.bump();
    store.setRefreshJti("");
  }

  function renewAccess(): { token: string; expiresAt: number } {
    const a = mint(PREFIX, "access", TTL_SEC);
    return { token: a.token, expiresAt: a.exp };
  }

  return { issue, renewAccess, read, verify, shouldRenew, refresh, staleRefresh, revokeAll };
}

/** 供前端显示的 TTL（秒） */
export const SESSION_TTL_SEC = TTL_SEC;
export const SESSION_REFRESH_TTL_SEC = REFRESH_TTL_SEC;
