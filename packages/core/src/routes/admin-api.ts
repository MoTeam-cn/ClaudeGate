import { sendJson } from "../http/respond.ts";
import { createRefreshUsage } from "../admin/usage.ts";
import { handleGet } from "../admin/get.ts";
import { handlePost } from "../admin/post.ts";
import type { AdminDeps } from "../admin/types.ts";
import type { GatewayContext } from "../types.ts";
import type { IncomingMessage, ServerResponse } from "node:http";

/**
 * 管理接口的 action 门面：/admin/api?action=<name>。
 *
 * 两层结构：
 *   - **这一层**（core）：`action` 直接对应处理器名，是实现的真相所在。
 *   - **REST 门面**（apps/api/src/routes/admin.ts）：控制台浏览器用的 /api/*，
 *     把 REST 动词与路径翻译成同一个 action 再交给这里。
 *
 * 保留 action 形式是为了内部与测试能精确点到某一个处理器，
 * 不必为了「查一次导出」去拼一条刚好等价的 REST 路径。
 * 鉴权与 REST 那条完全一致：同一个管理员令牌。
 */
export interface AdminApi {
  handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void>;
}

export function createAdminApi(
  ctx: GatewayContext,
  requireAdmin: (req: IncomingMessage, url: URL) => boolean
): AdminApi {
  const deps: AdminDeps = { ctx, refreshUsage: createRefreshUsage(ctx) };

  async function handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    if (!requireAdmin(req, url)) {
      sendJson(res, 401, { error: { message: "管理员令牌无效或缺失", code: "unauthorized" } });
      return;
    }
    const action = url.searchParams.get("action") ?? "overview";
    try {
      if ((req.method ?? "GET").toUpperCase() === "POST") await handlePost(deps, req, res, url, action);
      else await handleGet(deps, req, res, url, action);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      ctx.log.error("admin api error (" + action + "): " + msg);
      if (!res.headersSent) sendJson(res, 500, { error: { message: msg, code: "internal_error" } });
    }
  }

  return { handle };
}
