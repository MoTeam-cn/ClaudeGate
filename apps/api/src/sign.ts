import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";

/**
 * 请求签名。
 *
 * 目的不是替代票据，而是在票据之外再要一次「你手里确实有票据」的证明：
 * 票据一旦被 XSS/日志/代理偷走，攻击者可以直接拿去用；签名要求每个请求
 * 都带一个当场算出来的 HMAC + 一次性 nonce，重放窗口因此收窄到一次。
 *
 * 算法（前端脚本由 /api/sign.js 下发，混淆过 —— 公开的算法，混淆只是为了
 * 提高抄走成本，别把它当秘密）：
 *   bodyHash = SHA256(原始 body 字节) 的 hex，无 body 时为空串的 SHA256
 *   payload  = METHOD + "\n" + PATH + "\n" + TIMESTAMP + "\n" + NONCE + "\n" + bodyHash
 *   sign     = HMAC-SHA256(key = 会话票据, payload) 的 hex
 *
 * 头：X-Sign / X-Timestamp / X-Nonce
 */
export const SIGN_HEADERS = { sign: "x-sign", ts: "x-timestamp", nonce: "x-nonce" } as const;

/** 允许的时钟偏移（秒）：前后各 5 分钟 */
const WINDOW_SEC = 300;
/** nonce 至少要留一个窗口那么久，否则窗口内可以重放 */
const NONCE_TTL_MS = (WINDOW_SEC + 60) * 1000;
const NONCE_MAX = 5000;

export type SignMode = "off" | "warn" | "on";

export interface SignedParts {
  method: string;
  path: string;
  ts: string;
  nonce: string;
  body: Buffer;
}

export function bodyHashOf(body: Buffer): string {
  return createHash("sha256").update(body).digest("hex");
}

/** 签名串 —— 前端脚本里是同一套拼接顺序，改这里必须同步改 sign-script.ts */
export function signPayload(p: SignedParts): string {
  return [p.method.toUpperCase(), p.path, p.ts, p.nonce, bodyHashOf(p.body)].join("\n");
}

export function signOf(ticket: string, p: SignedParts): string {
  return createHmac("sha256", ticket).update(signPayload(p)).digest("hex");
}

interface NonceEntry {
  at: number;
}

export interface SignGuard {
  /** true = 通过（或模式为 off/warn） */
  check(req: FastifyRequest, reply: FastifyReply, ticket: string, body?: Buffer): boolean;
  stats(): { seen: number; rejected: number; replays: number; tracked: number };
}

export function createSignGuard(mode: SignMode): SignGuard {
  const seen = new Map<string, NonceEntry>();
  let rejected = 0;
  let replays = 0;
  let hits = 0;

  function sweep(): void {
    const cut = Date.now() - NONCE_TTL_MS;
    for (const [k, v] of seen) {
      if (v.at < cut) seen.delete(k);
      else break;
    }
    /* 超过上限时丢最旧的一半，宁可能重放也不让内存涨 */
    if (seen.size <= NONCE_MAX) return;
    const keys = [...seen.keys()].slice(0, seen.size - NONCE_MAX / 2);
    for (const k of keys) seen.delete(k);
  }

  return {
    check(req, reply, ticket, explicitBody): boolean {
      if (mode === "off") return true;
      const h = req.headers;
      const sign = String(h[SIGN_HEADERS.sign] ?? "");
      const ts = String(h[SIGN_HEADERS.ts] ?? "");
      const nonce = String(h[SIGN_HEADERS.nonce] ?? "");
      hits++;

      function reject(why: string): boolean {
        rejected++;
        if (mode === "warn") {
          req.log.warn("[sign] " + why + "（SIGN_MODE=warn，放行）");
          return true;
        }
        void reply.code(401).send({
          code: "BAD_SIGNATURE",
          data: null,
          msg: "签名校验失败：" + why,
          time: Date.now(),
          rid: randomUUID()
        });
        return false;
      }

      if (!sign || !ts || !nonce) return reject("缺 X-Sign / X-Timestamp / X-Nonce");
      const tsNum = Number(ts);
      if (!Number.isFinite(tsNum)) return reject("时间戳不是数字");
      const drift = Math.abs(Date.now() / 1000 - tsNum);
      if (drift > WINDOW_SEC) return reject("时间戳偏移 " + Math.round(drift) + "s，超出 ±" + WINDOW_SEC + "s");

      sweep();
      if (seen.has(nonce)) {
        replays++;
        return reject("nonce 已用过（重放）");
      }

      const url = req.raw.url ?? "/";
      const path = url.split("?")[0] ?? "/";
      const body = explicitBody ?? Buffer.alloc(0);
      const expect = signOf(ticket, { method: req.method, path, ts, nonce, body });
      const a = Buffer.from(expect, "hex");
      const b = Buffer.from(sign.replace(/[^0-9a-f]/gi, ""), "hex");
      if (a.length !== b.length || !timingSafeEqual(a, b)) return reject("签名不匹配");

      seen.set(nonce, { at: Date.now() });
      return true;
    },
    stats() {
      return { seen: hits, rejected, replays, tracked: seen.size };
    }
  };
}

export { signScript } from "./sign-script.ts";
