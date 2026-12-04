import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import type { GatewayRuntime } from "@claudegate/core/src/server.ts";
import type { Sessions } from "../session.ts";
import { readJsonBody } from "../http.ts";

/**
 * 登录态的三个接口。
 *
 *   POST   /api/session   拿密钥换票据（唯一一次传密钥）
 *   GET    /api/session   当前有没有票据（前端启动时探一下）
 *   DELETE /api/session   退出
 *
 * 票据是 HttpOnly Cookie，前端读不到也不需要读 —— 只要看 GET 是不是 200。
 */
export function registerSessionRoutes(
  app: FastifyInstance,
  runtime: GatewayRuntime,
  sessions: Sessions
): void {
  app.post("/api/session", async (req: FastifyRequest, reply: FastifyReply) => {
    const body = await readJsonBody(req);
    const key = typeof body.key === "string" ? body.key.trim() : "";
    if (!key) {
      return reply.code(400).send({ error: { message: "缺少登录密钥", code: "invalid_input" } });
    }

    /* 校验走的还是 adminKey —— 密钥本身没变，只是不再逐请求外传 */
    if (!runtime.ctx.adminKey.verify(key)) {
      runtime.log.warn("control panel login failed from " + String(req.ip ?? "?"));
      /* 不区分「密钥错」和「格式错」，少给爆破一点信息 */
      return reply.code(401).send({ error: { message: "登录密钥无效", code: "unauthorized" } });
    }

    const exp = sessions.issue(req, reply);
    runtime.log.info("control panel login ok from " + String(req.ip ?? "?"));
    return { ok: true, data: { expiresAt: exp } };
  });

  app.get("/api/session", async (req: FastifyRequest, reply: FastifyReply) => {
    if (!sessions.verify(req)) {
      return reply.code(401).send({ error: { message: "未登录", code: "unauthorized" } });
    }
    /* 快到期就顺手换一张，用户感觉不到 */
    if (sessions.shouldRenew(req)) {
      const exp = sessions.issue(req, reply);
      return { ok: true, data: { renewed: true, expiresAt: exp } };
    }
    return { ok: true, data: { renewed: false } };
  });

  app.delete("/api/session", async (_req: FastifyRequest, reply: FastifyReply) => {
    /* 光清 Cookie 不够：票据是无状态的，被拷走的那份在过期前还能用。
       代次 +1 让这一波票据全部作废。 */
    sessions.clear(reply);
    sessions.revokeAll();
    runtime.log.info("control panel logged out, all sessions revoked");
    return { ok: true, data: { loggedOut: true } };
  });
}
