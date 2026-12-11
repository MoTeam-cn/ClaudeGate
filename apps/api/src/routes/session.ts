import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import type { GatewayRuntime } from "@claudegate/core/src/server.ts";
import type { Sessions } from "#api/session";
import { SESSION_REFRESH_TTL_SEC, SESSION_TTL_SEC } from "#api/session";
import { readJsonBody } from "#api/http";
import { fail, ok } from "#api/reply";

/**
 * 登录态的三个接口。
 *
 *   POST   /api/session          拿密钥换票据（唯一一次传密钥）→ 返回 access + refresh
 *   POST   /api/session/refresh  用 refresh 静默换新 access（前端无感，用户不用管）
 *   GET    /api/session          当前票据还有效吗（前端启动时探一下，顺带续期）
 *   DELETE /api/session          退出，并让所有旧票据作废
 *
 * 票据走 Authorization: Bearer <token>，不用 Cookie。
 */
export function registerSessionRoutes(
  app: FastifyInstance,
  runtime: GatewayRuntime,
  sessions: Sessions,
  version: string
): void {
  app.post("/api/session", async (req: FastifyRequest, reply: FastifyReply) => {
    const body = await readJsonBody(req);
    const key = typeof body.key === "string" ? body.key.trim() : "";
    if (!key) return fail(req, reply, "INVALID_INPUT", 400);

    /* 校验走的还是 adminKey —— 密钥本身没变，只是不再逐请求外传 */
    if (!runtime.ctx.adminKey.verify(key)) {
      runtime.log.warn("control panel login failed from " + String(req.ip ?? "?"));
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
   * 这个端点必须免鉴权（access 已经过期了才来换），但 refresh 本身是签过名、
   * 带代次的，登出后立刻失效。
   *
   * ===== 为什么还要看 access =====
   *
   * refresh 是一次性的。两个标签页共用一个，A 先换新票就把 jti 轮换掉了，
   * B 手里那张瞬间变成「真票但已被消费」。以前这里直接 401，前端只能登出 ——
   * 用户开着两个标签页就会被莫名踢下线。
   *
   * 所以：refresh 用不了、但请求**自带一张有效的 access 票**时，认定「这个会话
   * 本来就是登录状态」，直接再发一对新票。注意这一条只在「票是真的」时生效 ——
   * 签名/代次/过期任一不过关，staleRefresh 就是 false，照旧 401。
   */
  app.post("/api/session/refresh", async (req: FastifyRequest, reply: FastifyReply) => {
    const body = await readJsonBody(req);
    const raw = typeof body.refreshToken === "string" ? body.refreshToken.trim() : "";
    if (!raw) return fail(req, reply, "INVALID_INPUT", 400);
    let issued = sessions.refresh(raw);
    let recovered = false;
    if (!issued && sessions.staleRefresh(raw) && sessions.verify(req)) {
      issued = sessions.issue();
      recovered = true;
      runtime.log.info("session refresh recovered by access ticket from " + String(req.ip ?? "?"));
    }
    if (!issued) return fail(req, reply, "UNAUTHORIZED", 401);
    return ok(req, {
      token: issued.token,
      expiresAt: issued.expiresAt,
      refreshToken: issued.refreshToken,
      refreshExpiresAt: issued.refreshExpiresAt,
      /* 前端可以据此知道「这次是靠 access 兜回来的」，日志里能看到 */
      recovered,
      version
    });
  });

  app.get("/api/session", async (req: FastifyRequest, reply: FastifyReply) => {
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

  app.delete("/api/session", async (req: FastifyRequest, reply: FastifyReply) => {
    /* 光让客户端丢掉票据不够：票据是无状态的，被拷走的那份在过期前还能用。
       代次 +1 让这一波票据全部作废。 */
    sessions.revokeAll();
    runtime.log.info("control panel logged out, all sessions revoked");
    return ok(req, { loggedOut: true });
  });
}
