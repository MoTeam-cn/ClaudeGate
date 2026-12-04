/**
 * 控制台登录态。
 *
 * ===== 为什么不再用请求头回传管理员密钥 =====
 *
 * 以前每个 /api/* 请求都带 x-admin-token: <面板登录密钥>，前端把它存在
 * localStorage 里。两个问题：
 *   1. localStorage 能被任何一段 XSS 读走 —— 拿到的是**长期主密钥**，
 *      而主密钥还能重置别人的密钥、导出整个号池
 *   2. 主密钥在每个请求里反复出现，被抓包、被扩展读取的机会成倍增加
 *
 * 现在的做法：
 *   · 登录时把密钥 POST 一次，服务端校验后发一个**短期会话票据**（HttpOnly Cookie）
 *   · 浏览器 JS 从头到尾碰不到票据，XSS 也偷不走
 *   · 票据 12 小时过期，剩不到 2 小时自动续期（滑动窗口）
 *   · Cookie 是 SameSite=Strict，跨站请求根本带不上它
 *   · 改状态的方法还要带 x-cg-csrf 头 —— 跨站表单设不了自定义头，多一道闸
 *
 * 票据形如 p1.<b64url(payload)>.<b64url(hmac)>，HMAC 用网关的 data/secret，
 * 所以删掉 data/secret 重启等于让全部会话失效。
 *
 * ===== 登出要真的作废 =====
 * 票据是无状态的，光删浏览器上的 Cookie 的话，被人拷走的那一份在过期前照样能用。
 * 所以票据里带一个「代次」gen，服务端记在 settings 里；登出就把 gen +1，
 * 所有旧票据立刻作废。一个整数就够，不用维护会话表。
 */

import crypto from "node:crypto";

import type { FastifyReply, FastifyRequest } from "fastify";

const COOKIE_NAME = "cg_session";
const PREFIX = "p1";
const TTL_SEC = 12 * 3600;
/** 剩不到这么久就续期，避免用户用着用着被踢 */
const RENEW_BEFORE_SEC = 2 * 3600;

export const CSRF_HEADER = "x-cg-csrf";

interface Payload {
  v: number;
  sub: string;
  iat: number;
  exp: number;
  /** 会话代次；服务端 +1 就让所有旧票据作废 */
  gen: number;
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
  cookieName: string;
  /** 发一张新票据并写进响应 Cookie，返回过期时刻（秒） */
  issue(req: FastifyRequest, reply: FastifyReply): number;
  /** 请求里有有效票据吗 */
  verify(req: FastifyRequest): boolean;
  /** 票据快到期了吗（该续期） */
  shouldRenew(req: FastifyRequest): boolean;
  /** 只清浏览器上的 Cookie */
  clear(reply: FastifyReply): void;
  /** 让**所有**已发出的票据立刻作废（登出、换密钥时用） */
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

export function createSessions(secret: string, store: SessionStore): Sessions {
  if (!secret) {
    /* createStore 一定会填这个值；空着跑到这里说明启动顺序被改坏了，宁可不发票据 */
    throw new Error("会话签名密钥为空，无法签发控制台票据");
  }

  const key = "cg-session" + String.fromCharCode(0) + secret;

  function issue(req: FastifyRequest, reply: FastifyReply): number {
    const iat = nowSec();
    const exp = iat + TTL_SEC;
    const payload: Payload = { v: 1, sub: "admin", iat, exp, gen: store.gen() };
    const body = b64url(Buffer.from(JSON.stringify(payload), "utf8"));
    const token = PREFIX + "." + body + "." + sign(key, body);

    reply.setCookie(COOKIE_NAME, token, {
      path: "/",
      httpOnly: true,
      sameSite: "strict",
      /* 反向代理后面把 https 透传出来才加 Secure —— 本地 http 调试加了就再也发不出去 */
      secure: isHttps(req),
      maxAge: TTL_SEC
    });
    return exp;
  }

  function parse(req: FastifyRequest): Payload | null {
    const raw = (req.cookies as Record<string, string | undefined> | undefined)?.[COOKIE_NAME];
    if (!raw) return null;
    const parts = raw.split(".");
    if (parts.length !== 3 || parts[0] !== PREFIX) return null;

    const body = parts[1];
    const want = sign(key, body);
    const got = parts[2];
    /* 定长比较，避免用 === 比较签名 */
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
    return parse(req) !== null;
  }

  function shouldRenew(req: FastifyRequest): boolean {
    const p = parse(req);
    if (!p) return false;
    return p.exp - nowSec() < RENEW_BEFORE_SEC;
  }

  function clear(reply: FastifyReply): void {
    reply.clearCookie(COOKIE_NAME, { path: "/" });
  }

  function revokeAll(): void {
    store.bump();
  }

  return { cookieName: COOKIE_NAME, issue, verify, shouldRenew, clear, revokeAll };
}

function isHttps(req: FastifyRequest): boolean {
  if (req.protocol === "https") return true;
  const proto = String(req.headers["x-forwarded-proto"] ?? "").toLowerCase();
  return proto.split(",")[0]?.trim() === "https";
}

/** 安全的动词不需要 CSRF 头 */
export function isSafeMethod(method: string): boolean {
  const m = method.toUpperCase();
  return m === "GET" || m === "HEAD" || m === "OPTIONS";
}
