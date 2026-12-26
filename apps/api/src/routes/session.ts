import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import type { GatewayRuntime } from "@claudegate/core/src/server.ts";
import type { Sessions } from "#api/session";
import { SESSION_REFRESH_TTL_SEC, SESSION_TTL_SEC } from "#api/session";
import { readJsonBody } from "#api/http";
import { fail, ok } from "#api/reply";
import { LOGIN_COOKIE, cookieValue, type LoginChallenges } from "#api/login-challenge";

/**
 * 登录态接口（全部挂在控制台 API 前缀下，即 <PANEL_PATH>/api/...）。
 *
 *   GET    <base>/session/challenge  登录握手：发 CSRF token + 一次性挑战（Cookie）
 *   POST   <base>/session            拿「密钥 + 两个握手凭证」换票据（唯一一次传密钥）
 *   POST   <base>/session/refresh    用 refresh 静默换新 access（前端无感，用户不用管）
 *   GET    <base>/session            当前票据还有效吗（前端启动时探一下，顺带续期）
 *   DELETE <base>/session            退出，并让所有旧票据作废
 *
 * 票据走 Authorization: Bearer <token>，不用 Cookie。
 *
 * ===== 为什么登录要多一步握手 =====
 *
 * 公网暴露后，POST session 是唯一一个「拿密钥就能换长期票据」的入口。
 * 以前它直接收 {key}：脚本可以直接打，跨站页面也能拿用户的浏览器打。
 * 现在必须先 GET challenge 拿到两样东西，并在同一个请求里同时交出来：
 *
 *   ① X-CSRF-Token 头 = csrf —— 跨站页面读不到响应，也带不了自定义头；
 *   ② body.challenge = Cookie(cg_login) = challenge —— HttpOnly + SameSite=Strict
 *      的双提交；跨站请求带不上这个 Cookie。
 *
 * 两条都对，服务端才去验管理员密钥；否则 403 LOGIN_CHALLENGE。
 * challenge 是一次性的：用一次就删，120 秒过期，不管这次密钥对不对。
 */
export function registerSessionRoutes(
  app: FastifyInstance,
  runtime: GatewayRuntime,
  sessions: Sessions,
  version: string,
  apiBase: string,
  challenges: LoginChallenges
): void {
  const base = apiBase;

  /** 睡眠一小会儿 —— 登录失败与 /v1 鉴权失败共用同一个「统一延迟」开关 */
  const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

  app.get(base + "/session/challenge", async (req: FastifyRequest, reply: FastifyReply) => {
    const c = challenges.issue();
    reply.header("cache-control", "no-store");
    /*
     * 挑战 Cookie：HttpOnly（JS 读不到，XSS 拿不走）+ SameSite=Strict（跨站请求不会带）
     * + Path 限定在这一个前缀下（别的接口收不到）+ 120 秒。
     * 面板常跑在 http 上，所以不加 Secure —— 加了在 http 下整个登录就废了。
     */
    reply.header(
      "set-cookie",
      LOGIN_COOKIE + "=" + c.challenge + "; Path=" + base + "/session; HttpOnly; SameSite=Strict; Max-Age=" + c.expiresIn
    );
    return ok(req, c);
  });

  app.post(base + "/session", async (req: FastifyRequest, reply: FastifyReply) => {
    const body = await readJsonBody(req);
    const key = typeof body.key === "string" ? body.key.trim() : "";
    const challenge = typeof body.challenge === "string" ? body.challenge : "";
    const csrf = String(req.headers["x-csrf-token"] ?? "");
    const cookie = cookieValue(
      typeof req.headers.cookie === "string" ? req.headers.cookie : undefined,
      LOGIN_COOKIE
    );

    /* 先验握手凭证：缺一样就不看密钥（也不泄露「密钥对不对」） */
    if (!challenge || !csrf || !cookie || cookie !== challenge) {
      return fail(req, reply, "LOGIN_CHALLENGE", 403);
    }
    if (challenges.consume(challenge, csrf) !== "ok") {
      return fail(req, reply, "LOGIN_CHALLENGE", 403);
    }

    if (!key) return fail(req, reply, "INVALID_INPUT", 400);

    /* 校验走的还是 adminKey —— 密钥本身没变，只是不再逐请求外传 */
    if (!runtime.ctx.adminKey.verify(key)) {
      runtime.log.warn("control panel login failed from " + String(req.ip ?? "?"));
      /* 与 /v1 的「错误 key 统一延迟」同一口径：错密钥要等一会儿才回 */
      if (runtime.cfg.authFailDelayMs > 0) await sleep(runtime.cfg.authFailDelayMs);
      /* 不区分「密钥错」和「格式错」，少给爆破一点信息 */
      return fail(req, reply, "BAD_KEY", 401);
    }

    const issued = sessions.issue();
    runtime.log.info("control panel login ok from " + String(req.ip ?? "?"));
    return ok(req, {
      token: issued.token,
      expiresAt: issued.expiresAt,
      ttl: SESSION_TTL_SEC,
      refreshToken: issued.refreshToken,
      refreshExpiresAt: issued.refreshExpiresAt,
      refreshTtl: SESSION_REFRESH_TTL_SEC,
      version
    });
  });

  /*
   * 静默续期：access 过期前，前端拿 refresh 换一张新的。
   * 这个端点必须免鉴权（access 已经过期了才来换），但 refresh 自己就是凭证。
   *
   * ===== 消费即吊销，没有任何宽限 =====
   *
   * refresh 一次性：换一次就作废，重放一律 401。中间试过给 10 分钟宽限，
   * 那是错的 —— 重放会再发一对新票，等于把一张本该作废的旧票变成了
   * 「10 分钟内无限续」的永久后门（实测重放 10 次换来 10 张不同的 30 天票）。
   *
   * 多标签页不靠宽限期兜：前端换票失败会重读 localStorage 拿别人的新票重试
   * （apps/web/src/api/refresh.ts），失败后各标签页自然收敛到同一张票。
   *
   * 拒绝时按原因给不同的 code，日志里也写一行：以前四种原因全回
   * UNAUTHORIZED，出了事只能猜。
   */
  app.post(base + "/session/refresh", async (req: FastifyRequest, reply: FastifyReply) => {
    const body = await readJsonBody(req);
    const raw = typeof body.refreshToken === "string" ? body.refreshToken.trim() : "";
    if (!raw) return fail(req, reply, "INVALID_INPUT", 400);

    const r = sessions.refresh(raw);
    if (r.ok) {
      return ok(req, {
        token: r.issued.token,
        expiresAt: r.issued.expiresAt,
        refreshToken: r.issued.refreshToken,
        refreshExpiresAt: r.issued.refreshExpiresAt,
        version
      });
    }

    /* 重放要单独告警：正常使用不会触发，触发基本都是票被复制出去了 */
    if (r.reason === "replay") {
      runtime.log.warn(
        "refresh token replay detected from " + String(req.ip ?? "?") + " rid=" + String(req.cgRid ?? "-")
      );
    }

    /*
     * 把原因写进日志：刷新失败是用户最容易报上来的问题，
     * 只有 UNAUTHORIZED 一个 code 的话，服务端根本分不清是哪一种。
     * code 也分开给：前端可以据此只对「真过期」跳登录页。
     */
    const code =
      r.reason === "expired" ? "REFRESH_EXPIRED"
        : r.reason === "revoked" ? "REFRESH_REVOKED"
        : r.reason === "replay" ? "REFRESH_REPLAY"
        : r.reason === "unknown" ? "REFRESH_STALE"
        : "REFRESH_INVALID";
    runtime.log.warn(
      "session refresh rejected (" + r.reason + ") from " + String(req.ip ?? "?") + " rid=" + String(req.cgRid ?? "-")
    );
    return fail(req, reply, code, 401);
  });

  app.get(base + "/session", async (req: FastifyRequest, reply: FastifyReply) => {
    const p = sessions.read(req);
    if (!p) return fail(req, reply, "UNAUTHORIZED", 401);

    /*
     * 快到期就顺手续个 access。
     * 这里**不换 refresh** —— refresh 是一次性的，多个标签页共用一个，
     * 谁先续期谁就把别人的作废了，表现为「另一个标签页莫名其妙被登出」。
     */
    if (sessions.shouldRenew(req)) {
      const a = sessions.renewAccess();
      return ok(req, { authed: true, renewed: true, token: a.token, expiresAt: a.expiresAt, version });
    }
    return ok(req, { authed: true, renewed: false, expiresAt: p.exp, version });
  });

  app.delete(base + "/session", async (req: FastifyRequest, reply: FastifyReply) => {
    /* 光让客户端丢掉票据不够：票据是无状态的，被拷走的那份在过期前还能用。
       代次 +1 让这一波票据全部作废。 */
    sessions.revokeAll();
    runtime.log.info("control panel logged out, all sessions revoked");
    return ok(req, { loggedOut: true });
  });
}
