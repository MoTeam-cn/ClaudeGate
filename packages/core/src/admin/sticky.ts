import { sendJson } from "#core/http/respond";

import type { AdminDeps } from "#core/admin/types";

/**
 * 会话粘性调度板。
 *
 * 回答的是「这个会话现在打到哪个号上」。默认会自动分配，但排查问题、压测、
 * 或者想让某个会话固定走某个号时，手动钉一下比改配置重启快得多。
 *
 * 三种操作对应面板上的三种交互：下拉框选、拖箭头、手输账号。
 */
export function getSticky(deps: AdminDeps, res: unknown): boolean {
  const { ctx } = deps;
  const accounts = ctx.accounts.list().map((a) => ({
    id: a.id,
    label: a.label,
    plan: a.usage?.subscriptionType ?? null,
    status: a.status,
    kind: a.kind
  }));
  sendJson(res as never, 200, {
    ok: true,
    data: {
      entries: ctx.scheduler.stickyEntries(),
      accounts,
      strategy: ctx.cfg.poolStrategy,
      stickyTtlSec: ctx.cfg.poolStickySec
    }
  });
  return true;
}

export function postSticky(deps: AdminDeps, res: unknown, action: string, body: Record<string, unknown>): boolean {
  const { ctx } = deps;
  const str = (k: string): string => (typeof body[k] === "string" ? (body[k] as string) : "");

  switch (action) {
    case "sticky.pin": {
      const sessionKey = str("sessionKey");
      const accountId = str("accountId");
      if (!sessionKey || !accountId) {
        sendJson(res as never, 400, { error: { message: "缺少 sessionKey 或 accountId", code: "invalid_input" } });
        return true;
      }
      const entry = ctx.scheduler.pin(sessionKey, accountId, str("label") || undefined);
      if (!entry) {
        sendJson(res as never, 404, { error: { message: "账号不存在", code: "not_found" } });
        return true;
      }
      sendJson(res as never, 200, { ok: true, data: { entry, entries: ctx.scheduler.stickyEntries() } });
      return true;
    }

    case "sticky.unpin": {
      const sessionKey = str("sessionKey");
      if (!sessionKey) {
        sendJson(res as never, 400, { error: { message: "缺少 sessionKey", code: "invalid_input" } });
        return true;
      }
      ctx.scheduler.unpin(sessionKey);
      sendJson(res as never, 200, { ok: true, data: { entries: ctx.scheduler.stickyEntries() } });
      return true;
    }

    case "sticky.unpinAll":
      ctx.scheduler.unpinAll();
      sendJson(res as never, 200, { ok: true, data: { entries: ctx.scheduler.stickyEntries() } });
      return true;

    default:
      return false;
  }
}
