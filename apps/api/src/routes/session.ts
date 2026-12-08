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
   */
  app.post("/api/session/refresh", async (req: FastifyRequest, reply: FastifyReply) => {
    const body = await readJsonBody(req);
    const raw = typeof body.refreshToken === "string" ? body.refreshToken.trim() : "";
    if (!raw) return fail(req, reply, "INVALID_INPUT", 400);
    const issued = sessions.refresh(raw);
    if (!issued) return fail(req, reply, "UNAUTHORIZED", 401);
    return ok(req, {
      token: issued.token,
      expiresAt: issued.expiresAt,
      refreshToken: issued.refreshToken,
      refreshExpiresAt: issued.refreshExpiresAt,
      version
    });
  });

  app.get("/api/session", async (req: FastifyRequest, reply: FastifyReply) => {
    const p = sessions.read(req);
    if (!p) return fail(req, reply, "UNAUTHORIZED", 401);

    /* 快到期就顺手换一张，用户感觉不到 */
    if (sessions.shouldRenew(req)) {
      const issued = sessions.issue();
      return ok(req, {
        authed: true,
        renewed: true,
        token: issued.token,
        expiresAt: issued.expiresAt,
        refreshToken: issued.refreshToken,
        refreshExpiresAt: issued.refreshExpiresAt,
        version
      });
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
