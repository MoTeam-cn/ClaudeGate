import { sendJson } from "#core/http/respond";

import type { AdminDeps } from "#core/admin/types";

/**
 * 备份接口。
 *
 * 面板上要能：看有没有备份、什么时候跑的、占多少空间、立刻跑一次、改时间和份数。
 * 自动备份在后台按小时点跑（见 backup/index.ts），这里只是手动入口与配置。
 */
export function getBackup(deps: AdminDeps, res: unknown): void {
  const { ctx } = deps;
  const state = ctx.backup.state();
  sendJson(res as never, 200, {
    ok: true,
    data: {
      ...state,
      dbFile: "gateway.db",
      /** WAL 模式下主库旁边还有 -wal / -shm，备份用 VACUUM INTO 不受影响 */
      wal: true
    }
  });
}

export async function postBackup(deps: AdminDeps, res: unknown, action: string, body: Record<string, unknown>): Promise<boolean> {
  const { ctx } = deps;

  switch (action) {
    case "backup.run": {
      try {
        const file = await ctx.backup.run();
        sendJson(res as never, 200, { ok: true, data: { file, state: ctx.backup.state() } });
      } catch (e) {
        sendJson(res as never, 500, {
          error: { message: e instanceof Error ? e.message : String(e), code: "backup_failed" }
        });
      }
      return true;
    }

    case "backup.save": {
      const patch: Record<string, string> = {};
      if (typeof body.enabled === "boolean") patch.backupEnabled = body.enabled ? "on" : "off";
      if (body.hour !== undefined) {
        const h = Number(body.hour);
        if (!Number.isFinite(h) || h < 0 || h > 23) {
          sendJson(res as never, 400, { error: { message: "小时要在 0-23 之间", code: "invalid_input" } });
          return true;
        }
        patch.backupHour = String(Math.floor(h));
      }
      if (body.keep !== undefined) {
        const k = Number(body.keep);
        if (!Number.isFinite(k) || k < 1 || k > 30) {
          sendJson(res as never, 400, { error: { message: "保留份数要在 1-30 之间", code: "invalid_input" } });
          return true;
        }
        patch.backupKeep = String(Math.floor(k));
      }
      if (Object.keys(patch).length) ctx.settings.setMany(patch);
      /* 改完立刻按新配置重排定时器，不用重启 */
      ctx.backup.start();
      sendJson(res as never, 200, { ok: true, data: ctx.backup.state() });
      return true;
    }

    default:
      return false;
  }
}
