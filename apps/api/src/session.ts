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
 *   · 12 小时过期，剩不到 2 小时自动续期（滑动窗口）
 *   · 票据里带会话「代次」，登出/换密钥就把代次 +1，**所有**旧票据立刻作废；
 *     不然只清客户端手里的那一份，被拷走的副本在过期前照样能用
 *   · 签名密钥是网关的 data/secret，删掉它重启等于全清
 *
 * 代价说清楚：票据存在浏览器 localStorage 里，理论上 XSS 能读走。
 * 但它只有 12 小时、只代表「这个浏览器登录过」，不是能重置别人密钥的主密钥；
 * 真出事，在面板点一次退出登录就能让它在服务端失效。
 */

const PREFIX = "p1";
const TTL_SEC = 12 * 3600;
/** 剩不到这么久就续期，避免用户用着用着被踢 */
const RENEW_BEFORE_SEC = 2 * 3600;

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
}

export interface Issued {
  token: string;
  /** 过期时刻（秒） */
  expiresAt: number;
}

/** 代次存在 settings 里，删掉 data/ 目录等于全清 */
export interface SessionStore {
  gen(): number;
  bump(): number;
}

export function createSettingsSessionStore(settings: {
  get(key: string, fallback?: string): string | undefined;
  set(key: string, value: string): void;
}): SessionStore {
  const KEY = "sessionGen";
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
    }
  };
}

export interface Sessions {
  /** 发一张新票据 */
  issue(): Issued;
  /** 这个请求带的有效票据（没有就 null），顺便拿到过期时刻 */
  read(req: FastifyRequest): Payload | null;
  /** 票据还有效吗 */
  verify(req: FastifyRequest): boolean;
  /** 票据快到期了吗（该续期） */
  shouldRenew(req: FastifyRequest): boolean;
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

  function issue(): Issued {
    const iat = nowSec();
    const exp = iat + TTL_SEC;
    const payload: Payload = { v: 1, sub: "admin", iat, exp, gen: store.gen() };
    const body = b64url(Buffer.from(JSON.stringify(payload), "utf8"));
    return { token: PREFIX + "." + body + "." + sign(key, body), expiresAt: exp };
  }

  function read(req: FastifyRequest): Payload | null {
    const raw = tokenFrom(req);
    if (!raw) return null;
    const parts = raw.split(".");
    if (parts.length !== 3 || parts[0] !== PREFIX) return null;

    const body = parts[1] ?? "";
    const want = sign(key, body);
    const got = parts[2] ?? "";
    /* 定长比较，避免用 === 比签名 */
    if (got.length !== want.length) return null;
    if (!crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want))) return null;

    try {
      const p = JSON.parse(fromB64url(body).toString("utf8")) as Payload;
      if (p.v !== 1 || typeof p.exp !== "number" || typeof p.sub !== "string") return null;
      if (p.exp <= nowSec()) return null;
      /* 代次对不上 = 这一波会话已经被登出作废了 */
      if (p.gen !== store.gen()) return null;
      return p;
    } catch {
      return null;
    }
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
  }

  return { issue, read, verify, shouldRenew, revokeAll };
}

/** 供前端显示的 TTL（秒） */
export const SESSION_TTL_SEC = TTL_SEC;
