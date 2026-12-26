import { sendJson } from "#core/http/respond";
import { clampInt } from "#core/utils";
import { catalogStatus } from "#core/models";
import { dayString } from "#core/store/apikeys";
import type { RequestLogQuery, RuntimeLogQuery } from "#core/types";
import type { IncomingMessage, ServerResponse } from "node:http";
import { publicAccount, publicKey } from "#core/admin/views";
import { sharedDeviceId } from "#core/userid";
import { dbSchema, isSafeTransport } from "#core/admin/db";
import { getMoney, getPricing } from "#core/admin/pricing";
import { getInsight } from "#core/admin/insight";
import { getSticky } from "#core/admin/sticky";
import { getBackup } from "#core/admin/backup";
import { filesList, filesRead, fileRoots } from "#core/admin/files";
import type { AdminDeps } from "#core/admin/types";

function overview(deps: AdminDeps): Record<string, unknown> {
  const { cfg, accounts, keys, logs, scheduler, quota } = deps.ctx;
  /* 概览是读路径，但要把攒批中的用量先落库，否则今日统计会滞后几秒 */
  quota.flush();
  const snap = scheduler.snapshot();
  const all = accounts.list();
  const now = Date.now();
  return {
    publicUrl: cfg.publicUrl,
    guardMode: cfg.guardMode,
    stegoMode: cfg.stegoMode,
    reqIdInResponse: cfg.reqIdInResponse,
    injectMissing: cfg.injectMissing,
    /* 面板要能看出「设备指纹是按号分配还是全池共用」 */
    deviceIdMode: cfg.deviceIdMode,
    upstreamBase: cfg.upstreamBase,
    pool: {
      total: snap.accounts,
      active: snap.active,
      cooling: snap.cooling,
      exhausted: snap.exhausted,
      sticky: snap.sticky,
      disabled: all.filter((a) => a.status === "disabled").length,
      errored: all.filter((a) => a.status === "error").length,
      oauth: all.filter((a) => a.kind === "oauth").length,
      apikey: all.filter((a) => a.kind === "apikey").length,
      coolingList: all
        .filter((a) => a.cooldownUntil && a.cooldownUntil * 1000 > now)
        .map((a) => ({ id: a.id, label: a.label, until: a.cooldownUntil })),
      exhaustedList: all
        .filter((a) => a.status === "exhausted")
        .map((a) => ({
          id: a.id,
          label: a.label,
          until: a.exhaustedUntil,
          reason: a.exhaustedReason,
          /* 结构化原因：前端按 code 翻译，reason 只作兜底 */
          code: a.exhaustedCode ?? null,
          params: a.exhaustedParams ? JSON.parse(a.exhaustedParams) : null
        }))
    },
    keys: keys.list().length,
    stats: logs.stats(),
    today: keys.todayTotals(dayString()),
    /* 令牌巡检状态：上次跑的时间、刷了几个、有没有错 */
    tokenRefresh: deps.ctx.tokenRefresh.state(),
    /* 额度轮询与桶聚合（RPM/TPM/链路） */
    usageLoop: deps.ctx.usageLoop.state(),
    metrics: deps.ctx.metrics.snapshot()
  };
}

export async function handleGet(
  deps: AdminDeps,
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  action: string
): Promise<void> {
  const { cfg, accounts, keys, logs, settings } = deps.ctx;

  /* 告警 / 风控信号 / 额度洞察：拆在 insight.ts，没命中继续往下走 */
  if (getInsight(deps, res, url, action)) return;
  if (action === "backup") {
    getBackup(deps, res);
    return;
  }
  if (action === "scheduler.sticky") {
    getSticky(deps, res);
    return;
  }

  switch (action) {
    case "pricing":
      getPricing(deps, res);
      return;

    case "usage.money":
      getMoney(deps, res, url);
      return;

    case "overview":
      sendJson(res, 200, { ok: true, data: overview(deps) });
      return;

    /* 面板登录密钥的当前状态。只读，不含任何密钥材料，只有模式与时间 */
    case "admin.keyinfo":
      sendJson(res, 200, { ok: true, data: deps.ctx.adminKey.info() });
      return;

    case "accounts": {
      /* DEVICE_ID_MODE=shared 时全池一个 device_id：这里统一盖掉每行自己的那个，
         面板才能如实显示「大家用的是同一个指纹」 */
      const shared = cfg.deviceIdMode === "shared"
        ? sharedDeviceId(settings, () => accounts.firstDeviceId())
        : null;
      sendJson(res, 200, {
        ok: true,
        data: accounts.list().map((a) => {
          const base = publicAccount(a, deps.ctx);
          return shared ? { ...base, deviceId: shared, deviceIdShared: true } : base;
        })
      });
      return;
    }

    /* ---- 面板「数据库」/「文件」页（只读部分） ---- */
    case "db.schema":
      sendJson(res, 200, { ok: true, data: { ...dbSchema(deps), safeTransport: isSafeTransport(req) } });
      return;

    case "files.roots":
      sendJson(res, 200, { ok: true, data: fileRoots(cfg) });
      return;

    case "files.list":
      try {
        sendJson(res, 200, {
          ok: true,
          data: filesList(cfg, url.searchParams.get("root") ?? "data", url.searchParams.get("path") ?? "")
        });
      } catch (e) {
        sendJson(res, 403, {
          ok: false,
          error: { code: "FORBIDDEN", message: e instanceof Error ? e.message : String(e) }
        });
      }
      return;

    case "files.read":
      try {
        sendJson(res, 200, {
          ok: true,
          data: filesRead(cfg, url.searchParams.get("root") ?? "data", url.searchParams.get("path") ?? "")
        });
      } catch (e) {
        sendJson(res, 403, {
          ok: false,
          error: { code: "FORBIDDEN", message: e instanceof Error ? e.message : String(e) }
        });
      }
      return;

    /* 令牌后台巡检的状态：上次巡检时间、刷了几个、有没有错，
       以及「请求路径上兜底刷了几次」—— 这个数长期非零说明巡检没覆盖住 */
    case "account.tokenState":
      sendJson(res, 200, { ok: true, data: deps.ctx.tokenRefresh.state() });
      return;

    case "keys":
      sendJson(res, 200, { ok: true, data: keys.list().map((k) => publicKey(k, deps.ctx)) });
      return;

    case "logs.requests": {
      const q: RequestLogQuery = {
        limit: clampInt(url.searchParams.get("limit"), 50, 1, 500),
        offset: clampInt(url.searchParams.get("offset"), 0, 0, 1_000_000),
        outcome: url.searchParams.get("outcome") ?? undefined,
        protocol: url.searchParams.get("protocol") ?? undefined,
        apiKeyId: url.searchParams.get("apiKeyId") ?? undefined,
        accountId: url.searchParams.get("accountId") ?? undefined,
        search: url.searchParams.get("search") ?? undefined,
        since: url.searchParams.get("since") ? Number(url.searchParams.get("since")) : undefined
      };
      sendJson(res, 200, { ok: true, ...logs.queryRequests(q) });
      return;
    }

    case "logs.runtime": {
      const q: RuntimeLogQuery = {
        limit: clampInt(url.searchParams.get("limit"), 100, 1, 500),
        offset: clampInt(url.searchParams.get("offset"), 0, 0, 1_000_000),
        level: url.searchParams.get("level") ?? undefined,
        minLevel: url.searchParams.get("minLevel") ?? undefined,
        scope: url.searchParams.get("scope") ?? undefined,
        search: url.searchParams.get("search") ?? undefined,
        since: url.searchParams.get("since") ? Number(url.searchParams.get("since")) : undefined
      };
      sendJson(res, 200, { ok: true, ...logs.queryRuntime(q) });
      return;
    }

    /* 模型清单的状态：来源、条数、拉取时间、错误 */
    case "models.status":
      sendJson(res, 200, { ok: true, data: catalogStatus(deps.ctx) });
      return;

    case "settings":
      sendJson(res, 200, {
        ok: true,
        data: {
          guardMode: cfg.guardMode,
          stegoMode: cfg.stegoMode,
          reqIdInResponse: cfg.reqIdInResponse,
          injectMissing: cfg.injectMissing,
          deviceIdMode: cfg.deviceIdMode,
          poolStrategy: cfg.poolStrategy,
          poolStickySec: cfg.poolStickySec,
          /* 已固定的共用指纹；没有就是 null（第一次用到时才落库） */
          sharedDeviceId: settings.get("sharedDeviceId", "") || null,
          logRetentionDays: Number(settings.get("logRetentionDays", "14")),
          runtimeLogMax: Number(settings.get("runtimeLogMax", "20000")),
          authGuard: cfg.authGuard,
          authGuardMaxFails: cfg.authGuardMaxFails,
          authGuardWindowSec: cfg.authGuardWindowSec,
          authGuardBlockSec: cfg.authGuardBlockSec
        }
      });
      return;

    case "account.export":
      sendJson(res, 200, {
        ok: true,
        data: accounts.list().map((a) => ({
          id: a.id,
          label: a.label,
          kind: a.kind,
          status: a.status,
          email: a.email,
          scope: a.scope,
          expiresAt: a.expiresAt,
          hasRefreshToken: !!a.refreshToken,
          hasApiKey: !!a.apiKey
        }))
      });
      return;

    default:
      sendJson(res, 400, { error: { message: "unknown action: " + action, code: "unknown_action" } });
  }
}
