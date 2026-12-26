import type { FastifyInstance, FastifyRequest } from "fastify";

import type { GatewayRuntime } from "@claudegate/core/src/server.ts";
import { checkUpdate } from "#api/update";
import { ok } from "#api/reply";

/**
 * 更新检查。
 *
 * GET /api/update         → 走缓存（默认 6 小时）
 * GET /api/update?force=1 → 强制重查（设置页的「重新检查」用）
 *
 * 挂在 /api/ 下，所以受会话鉴权保护；它要出网，不该对匿名开放。
 */
export function registerUpdateRoutes(app: FastifyInstance, runtime: GatewayRuntime, apiBase: string): void {
  app.get(apiBase + "/update", async (req: FastifyRequest) => {
    const force = String((req.query as Record<string, unknown> | undefined)?.force ?? "") === "1";
    return ok(req, await checkUpdate(runtime.cfg, force));
  });
}
