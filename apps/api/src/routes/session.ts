import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import type { GatewayRuntime } from "@claudegate/core/src/server.ts";
import type { Sessions } from "#api/session";
import { SESSION_REFRESH_TTL_SEC, SESSION_TTL_SEC } from "#api/session";
import { readJsonBody } from "#api/http";
import { fail, ok } from "#api/reply";
import { createAuthGuard } from "@claudegate/core/src/security/auth-guard.ts";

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
/*
 * 控制台登录口的风控：和数据面 /v1 的认证风控同一套状态机，但状态独立。
 * 同一 IP 5 分钟内错 10 次 → 之后这个 IP 的**失败**登录请求限速 15 分钟
 * （再犯翻倍，上限 24 小时；每次失败延迟 250ms 起步）。
 * **正确的登录密钥永远能登** —— 先验密钥，失败之后风控才介入。
 * 这里用 req.ip（socket 地址，不信 x-forwarded-for）—— 登录口不能被伪造头绕过。
 */
const loginGuard = createAuthGuard(() => ({
  enabled: true,
  maxFails: 10,
  windowSec: 300,
  blockSec: 900,
  maxBlockSec: 86400,
  delayMs: 250
}));

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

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

    const ip = String(req.ip ?? "unknown");

    /* 校验走的还是 adminKey —— 密钥本身没变，只是不再逐请求外传。
       先验密钥：**正确的登录密钥永远能登**，限速只作用于「猜错」的请求。 */
    if (!runtime.ctx.adminKey.verify(key)) {
      runtime.log.warn("control panel login failed from " + String(req.ip ?? "?"));
      const failed = loginGuard.fail(ip);
      if (failed.blocked) {
        reply.header("retry-after", String(failed.retryAfterSec));
        if (failed.justBlocked) {
          runtime.log.warn("control panel login throttled: " + ip + " for " + failed.retryAfterSec + "s");
        }
        if (failed.delayMs > 0) await sleep(failed.delayMs);
        return fail(req, reply, "TOO_MANY_ATTEMPTS", 429, "登录失败次数过多，请 " + failed.retryAfterSec + " 秒后再试");
      }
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
  app.post("/api/session/refresh", async (req: FastifyRequest, reply: FastifyReply) => {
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
