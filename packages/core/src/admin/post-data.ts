import { sendJson } from "#core/http/respond";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AdminDeps } from "#core/admin/types";
import { dbQuery, isSafeTransport } from "#core/admin/db";

/**
 * 面板「数据库」页的执行入口。
 *
 * 读语句走只读白名单；写语句要求 `PANEL_DB_WRITE=on` 且带 confirm。
 * 结果里 `masked` 会告诉前端当前是否脱敏（明文 HTTP 一律脱敏）。
 */
export async function postData(
  deps: AdminDeps,
  req: IncomingMessage,
  res: ServerResponse,
  _url: URL,
  action: string,
  body: Record<string, unknown>
): Promise<boolean> {
  if (action !== "db.query") return false;

  const sql = String(body.sql ?? "");
  const limit = body.limit === undefined ? undefined : Number(body.limit);
  try {
    const data = dbQuery(deps, {
      sql,
      limit: Number.isFinite(limit) ? (limit as number) : undefined,
      confirm: body.confirm === true,
      safeTransport: isSafeTransport(req)
    });
    sendJson(res, 200, { ok: true, data });
  } catch (e) {
    sendJson(res, 400, {
      ok: false,
      error: { code: "INVALID_INPUT", message: e instanceof Error ? e.message : String(e) }
    });
  }
  return true;
}
