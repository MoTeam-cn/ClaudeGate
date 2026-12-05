import { lowerHeaders, headerValue } from "#core/utils";
import type { GatewayContext } from "#core/types";
import type { IncomingMessage } from "node:http";

/**
 * 管理接口的入口鉴权。
 *
 * 只有这一件事。以前这里还挂过 /、/login、/token、/healthz、/logout —— 全是自己的
 * HTTP 面子活，现在归 Fastify 或被删掉了（见 server.ts 的 publicRoutes 注释）。
 */
export function createAdminRoutes(ctx: GatewayContext) {
  /**
   * 密钥由 admin-key 模块管：首次启动自动派发，控制台里可重置。
   * 显式设了 ADMIN_TOKEN 时它完全接管（逃生口）。
   */
  function requireAdmin(req: IncomingMessage, url: URL): boolean {
    const h = lowerHeaders(req.headers);
    const given = headerValue(h["x-admin-token"] as string | string[] | undefined) || url.searchParams.get("key") || "";
    return ctx.adminKey.verify(given);
  }

  return { requireAdmin };
}
