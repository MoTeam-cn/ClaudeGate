import { signGatewayToken } from "../tokens.ts";
import { sendJson } from "../http/respond.ts";
import { readForm } from "../http/body.ts";
import type { GatewayContext } from "../types.ts";
import type { IncomingMessage, ServerResponse } from "node:http";

/**
 * Claude Code gateway 契约要求的令牌端点。
 *
 * 这是 core 里唯一剩下的「登录相关」HTTP 面。手写的 /login 两步页、/callback 回调
 * 落地页、/login/manual 表单 POST 都删了 —— 授权现在是控制台里的一段 UI，
 * 走管理接口的 oauth.start / oauth.finish（同一个 oauth-flow.ts）。
 */
export function createAuthRoutes(ctx: GatewayContext) {
  const { cfg, accounts } = ctx;

  /** 刷新端点（form-urlencoded） */
  async function oauthToken(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const params = await readForm(req, cfg.maxBodyBytes);
    const grant = params.get("grant_type") ?? "";
    if (grant !== "refresh_token" && grant !== "client_credentials") {
      sendJson(res, 400, { error: "unsupported_grant_type" });
      return;
    }
    const list = accounts.list();
    if (!list.length) {
      sendJson(res, 401, { error: "invalid_grant" });
      return;
    }
    const t = signGatewayToken(cfg, "default");
    const scope = list.find((a) => a.scope)?.scope ?? "";
    sendJson(res, 200, {
      access_token: t,
      token_type: "Bearer",
      expires_in: Math.floor(cfg.tokenTtlDays * 86400),
      refresh_token: t,
      scope
    });
  }

  return { oauthToken };
}
