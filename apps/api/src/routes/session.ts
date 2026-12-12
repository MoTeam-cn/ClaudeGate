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
   * ===== 两条兜底，都是为了「别把人莫名踢下线」 =====
   *
   * 1. **宽限重放**：票刚被消费过、10 分钟内又来了同一张 —— 多半是换票成功
   *    但响应丢了，或者两个标签页同时换。store 直接放行（via="grace"）。
   * 2. **access 兜底**：票是真的但不在有效名单里（比如另一个设备登出过），
   *    而请求**自带一张有效 access**，说明这个会话本来就是登录状态，再发一对。
   *    只在 reason="unknown" 时生效 —— 过期/代次不符/签名不对一律 401。
   *
   * 拒绝时按原因给不同的 code，日志里也写一行：以前四种原因全回
   * UNAUTHORIZED，出了事只能猜。
   */
  app.post("/api/session/refresh", async (req: FastifyRequest, reply: FastifyReply) => {
    const body = await readJsonBody(req);
    const raw = typeof body.refreshToken === "string" ? body.refreshToken.trim() : "";
    if (!raw) return fail(req, reply, "INVALID_INPUT", 400);

    const r = sessions.refresh(raw);
    if (r.ok) {
      runtime.log.info(
        "session refreshed (" + r.via + ") from " + String(req.ip ?? "?")
      );
      return ok(req, {
        token: r.issued.token,
        expiresAt: r.issued.expiresAt,
        refreshToken: r.issued.refreshToken,
        refreshExpiresAt: r.issued.refreshExpiresAt,
        /* grace = 这次是宽限放行；前端据此知道换票链路刚才丢过包 */
        recovered: r.via === "grace",
        version
      });
    }

    /* 票是真的、只是不在名单里：看看请求有没有带有效的 access */
    if (r.reason === "unknown" && sessions.verify(req)) {
      const issued = sessions.issue();
      runtime.log.info("session refresh recovered by access ticket from " + String(req.ip ?? "?"));
      return ok(req, {
        token: issued.token,
        expiresAt: issued.expiresAt,
        refreshToken: issued.refreshToken,
        refreshExpiresAt: issued.refreshExpiresAt,
        recovered: true,
        version
      });
    }

    /*
     * 把原因写进日志：刷新失败是用户最容易报上来的问题，
     * 只有 UNAUTHORIZED 一个 code 的话，服务端根本分不清是哪一种。
     * code 也分开给：前端可以据此只对「真过期」跳登录页。
     */
    const code =
      r.reason === "expired" ? "REFRESH_EXPIRED"
        : r.reason === "revoked" ? "REFRESH_REVOKED"
        : r.reason === "unknown" ? "REFRESH_STALE"
        : "REFRESH_INVALID";
    runtime.log.warn(
      "session refresh rejected (" + r.reason + ") from " + String(req.ip ?? "?") + " rid=" + String(req.cgRid ?? "-")
    );
    return fail(req, reply, code, 401);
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
