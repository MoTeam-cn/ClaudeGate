import crypto from "node:crypto";

/**
 * 登录握手凭证 —— 防 CSRF、防重放、防「直接打接口」。
 *
 * 以前 POST <apiBase>/session 只要带 {key} 就能换票据：公网暴露后，任何脚本、
 * 任何跨站页面都能直接打这个接口。现在登录必须先在同一个浏览器上下文里拿到
 * 一套握手凭证（GET <apiBase>/session/challenge）：
 *
 *   ① CSRF token —— 必须原样放进 X-CSRF-Token 请求头。跨站页面读不到这个响应
 *      （同源策略），也带不了自定义头（预检过不去）。
 *   ② 一次性登录挑战 challenge —— 必须出现在 POST body 的 challenge 字段，
 *      同时写进 HttpOnly + SameSite=Strict 的 Cookie（双提交）。服务端内存里
 *      存着这条记录：120 秒过期、用一次即删（不管成功还是失败）。
 *
 * 两条都由同一次 GET 下发；缺一条 POST 一律 403，密钥对不对都不看。
 */

/** 登录挑战存活时间（毫秒） */
export const LOGIN_CHALLENGE_TTL_MS = 120 * 1000;
/** 内存里最多留多少条，超了丢最旧的 */
const MAX = 2000;

export interface LoginChallengeView {
  /** 防 CSRF：放进 X-CSRF-Token 请求头 */
  csrf: string;
  /** 一次性登录挑战：放进 POST body 的 challenge 字段，同时写进 Cookie */
  challenge: string;
  /** 过期时刻（秒） */
  expiresAt: number;
  /** 还有多少秒过期 */
  expiresIn: number;
}

export type ChallengeResult = "ok" | "missing" | "expired" | "csrf";

export interface LoginChallenges {
  issue(): LoginChallengeView;
  /**
   * 校验并**消费**一条挑战：不管成功失败，这条 challenge 都作废（一次性）。
   * 返回 "ok" 才允许继续验管理员密钥。
   */
  consume(challenge: string, csrf: string): ChallengeResult;
  /** 当前未过期的条数（测试/排查用） */
  size(): number;
}

interface Entry {
  csrf: string;
  exp: number;
}

export function createLoginChallenges(now: () => number = Date.now): LoginChallenges {
  const map = new Map<string, Entry>();

  function sweep(t: number): void {
    for (const [k, v] of map) if (v.exp <= t) map.delete(k);
    while (map.size >= MAX) {
      const first = map.keys().next().value;
      if (first === undefined) break;
      map.delete(first);
    }
  }

  return {
    issue(): LoginChallengeView {
      const t = now();
      sweep(t);
      const challenge = crypto.randomBytes(24).toString("base64url");
      const csrf = crypto.randomBytes(24).toString("hex");
      const exp = t + LOGIN_CHALLENGE_TTL_MS;
      map.set(challenge, { csrf, exp });
      return {
        csrf,
        challenge,
        expiresAt: Math.floor(exp / 1000),
        expiresIn: Math.round(LOGIN_CHALLENGE_TTL_MS / 1000)
      };
    },

    consume(challenge: string, csrf: string): ChallengeResult {
      if (!challenge) return "missing";
      const rec = map.get(challenge);
      if (!rec) return "missing";
      /* 先删再判：无论 csrf 对不对、过没过期，这条 challenge 都不能再用第二次 */
      map.delete(challenge);
      if (rec.exp <= now()) return "expired";
      const a = Buffer.from(rec.csrf, "utf8");
      const b = Buffer.from(csrf, "utf8");
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return "csrf";
      return "ok";
    },

    size(): number {
      return map.size;
    }
  };
}

/** 登录挑战 Cookie 的名字；值就是 challenge 本身（HttpOnly，JS 读不到） */
export const LOGIN_COOKIE = "cg_login";

/** 从 Cookie 头里抠出某个名字的值（不引第三方 cookie 库） */
export function cookieValue(header: string | undefined, name: string): string {
  if (!header) return "";
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    if (part.slice(0, i).trim() === name) {
      try {
        return decodeURIComponent(part.slice(i + 1).trim());
      } catch {
        return part.slice(i + 1).trim();
      }
    }
  }
  return "";
}
