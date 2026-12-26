import { sendJson } from "#core/http/respond";
import { anomalies, failureBuckets, requestDetail, timeline, authOffenders, type SignalGroupBy } from "#core/analytics/signals";
import { poolInsight, accountInsight } from "#core/analytics/quota-insight";
import { ALERT_LABELS, type AlertKind } from "#core/alerts/types";
import type { IncomingMessage, ServerResponse } from "node:http";

import { createAlertStore } from "#core/alerts/store";
import type { AlertRule } from "#core/alerts/types";
import type { AdminDeps } from "#core/admin/types";

/**
 * 告警 / 风控信号 / 额度洞察 的面板接口。
 *
 * 拆成单独文件是因为 get.ts 已经很长；这里全是「读 + 少量写规则」，
 * 与账号/Key 那套写操作没有交集。
 */
const HOUR = 3_600_000;

export function getInsight(deps: AdminDeps, res: ServerResponse, url: URL, action: string): boolean {
  const { ctx } = deps;
  const now = Date.now();
  const from = Number(url.searchParams.get("from") ?? now - 24 * HOUR);
  const to = Number(url.searchParams.get("to") ?? now);

  switch (action) {
    case "alerts.rules":
      sendJson(res, 200, {
        ok: true,
        data: {
          rules: ctx.alerts ? deps.ctx.db.raw ? rulesOf(deps) : [] : [],
          channels: channelsOf(deps),
          state: ctx.alerts.state(),
          labels: ALERT_LABELS
        }
      });
      return true;

    case "alerts.events":
      sendJson(res, 200, {
        ok: true,
        data: { events: eventsOf(deps, Number(url.searchParams.get("limit") ?? 100)), labels: ALERT_LABELS }
      });
      return true;

    case "signals.failures": {
      const raw = String(url.searchParams.get("groupBy") ?? "hour");
      const groupBy: SignalGroupBy = raw === "account" || raw === "model" ? raw : "hour";
      sendJson(res, 200, { ok: true, data: { from, to, groupBy, buckets: failureBuckets(deps.ctx.db, { from, to, groupBy }) } });
      return true;
    }

    case "signals.anomalies":
      sendJson(res, 200, { ok: true, data: { rows: anomalies(deps.ctx.db, now) } });
      return true;

    case "signals.timeline":
      sendJson(res, 200, { ok: true, data: { events: timeline(deps.ctx.db, { from, to }) } });
      return true;

    /* 认证风控：当前封禁名单 + 24 小时内认证失败最多的来源 IP */
    case "security.auth": {
      const snap = ctx.authGuard.snapshot();
      sendJson(res, 200, {
        ok: true,
        data: { ...snap, offenders: authOffenders(ctx.db, now - 24 * HOUR) }
      });
      return true;
    }

    case "logs.request": {
      const id = String(url.searchParams.get("id") ?? "");
      const row = id ? requestDetail(deps.ctx.db, id) : null;
      if (!row) {
        sendJson(res, 404, { error: { message: "没有这条记录", code: "not_found" } });
        return true;
      }
      /* 顺手把金额算出来 —— 下钻时最常问的就是「这一条花了多少」 */
      const usage = {
        promptTokens: Number(row.prompt_tokens ?? 0),
        completionTokens: Number(row.completion_tokens ?? 0),
        cacheCreationTokens: Number(row.cache_creation_tokens ?? 0),
        cacheReadTokens: Number(row.cache_read_tokens ?? 0)
      };
      const cost = ctx.pricing.cost(String(row.model ?? ""), usage);
      sendJson(res, 200, { ok: true, data: { row, cost } });
      return true;
    }

    case "usage.insight":
      sendJson(res, 200, { ok: true, data: { accounts: poolInsight(deps.ctx.db, ctx.pricing, ctx.accounts, now) } });
      return true;

    case "usage.insight.one": {
      const id = String(url.searchParams.get("id") ?? "");
      const acc = ctx.accounts.list().find((a) => a.id === id);
      if (!acc) {
        sendJson(res, 404, { error: { message: "账号不存在", code: "not_found" } });
        return true;
      }
      sendJson(res, 200, {
        ok: true,
        data: accountInsight(deps.ctx.db, ctx.pricing, {
          id: acc.id,
          label: acc.label,
          plan: acc.usage?.subscriptionType ?? null,
          windows: acc.usage?.windows ?? {}
        }, now)
      });
      return true;
    }

    case "probe.egress": {
      const guard = ctx.egress;
      sendJson(res, 200, {
        ok: true,
        data: { configured: !!guard, current: guard ? guard.current() : null }
      });
      return true;
    }

    default:
      return false;
  }
}

export async function postInsight(deps: AdminDeps, res: ServerResponse, action: string, body: Record<string, unknown>): Promise<boolean> {
  const { ctx } = deps;
  const alerts = ctx.alerts;

  switch (action) {
    case "alerts.saveRule": {
      const kind = String(body.kind ?? "") as AlertKind;
      if (!ALERT_LABELS[kind]) {
        sendJson(res, 400, { error: { message: "未知规则类型", code: "invalid_input" } });
        return true;
      }
      const rule = saveRule(deps, body);
      sendJson(res, 200, { ok: true, data: { rule, rules: rulesOf(deps) } });
      return true;
    }

    case "alerts.deleteRule":
      deleteRule(deps, String(body.id ?? ""));
      sendJson(res, 200, { ok: true, data: { rules: rulesOf(deps) } });
      return true;

    case "alerts.saveChannel":
      sendJson(res, 200, { ok: true, data: { channels: saveChannel(deps, body) } });
      return true;

    case "alerts.deleteChannel":
      deleteChannel(deps, String(body.id ?? ""));
      sendJson(res, 200, { ok: true, data: { channels: channelsOf(deps) } });
      return true;

    case "alerts.test": {
      const id = String(body.channelId ?? "");
      const out = await alerts.test(id);
      sendJson(res, 200, { ok: true, data: out });
      return true;
    }

    case "alerts.check": {
      const fired = await alerts.evaluate();
      sendJson(res, 200, { ok: true, data: { fired: fired.length, events: eventsOf(deps, 50) } });
      return true;
    }

    case "security.auth.unblock": {
      const all = body.all === true || body.all === "true" || body.all === 1;
      const ip = String(body.ip ?? "").trim();
      if (all) {
        ctx.authGuard.clear();
        ctx.log.info("auth guard: all blocks cleared by panel");
      } else {
        if (!ip) {
          sendJson(res, 400, { error: { message: "缺少 ip", code: "invalid_input" } });
          return true;
        }
        ctx.authGuard.unblock(ip);
        ctx.log.info("auth guard: unblocked " + ip + " by panel");
      }
      sendJson(res, 200, { ok: true, data: ctx.authGuard.snapshot() });
      return true;
    }

    case "probe.run": {
      const guard = ctx.egress;
      if (!guard) {
        sendJson(res, 200, { ok: true, data: { configured: false, current: null } });
        return true;
      }
      const cur = await guard.refresh();
      sendJson(res, 200, { ok: true, data: { configured: true, current: cur } });
      return true;
    }

    default:
      return false;
  }
}


/* 用 store 的薄封装：store 本身无状态，只是包一层 db */
function rulesOf(deps: AdminDeps): AlertRule[] {
  return createAlertStore(deps.ctx.db).rules();
}
function channelsOf(deps: AdminDeps) {
  return createAlertStore(deps.ctx.db).channels();
}
function eventsOf(deps: AdminDeps, limit: number) {
  return createAlertStore(deps.ctx.db).events(limit);
}
function saveRule(deps: AdminDeps, body: Record<string, unknown>) {
  return createAlertStore(deps.ctx.db).saveRule({
    id: typeof body.id === "string" ? body.id : undefined,
    kind: String(body.kind ?? "pool_empty") as AlertKind,
    enabled: body.enabled === undefined ? true : !!body.enabled,
    threshold: Number(body.threshold ?? 0),
    windowSec: Number(body.windowSec ?? 600),
    cooldownSec: Number(body.cooldownSec ?? 1800),
    channelId: typeof body.channelId === "string" ? body.channelId : null
  });
}
function deleteRule(deps: AdminDeps, id: string): void {
  createAlertStore(deps.ctx.db).deleteRule(id);
}
function saveChannel(deps: AdminDeps, body: Record<string, unknown>) {
  createAlertStore(deps.ctx.db).saveChannel({
    id: typeof body.id === "string" ? body.id : undefined,
    url: String(body.url ?? ""),
    headers: typeof body.headers === "string" ? body.headers : null,
    template: typeof body.template === "string" ? body.template : null,
    enabled: body.enabled === undefined ? true : !!body.enabled
  });
  return channelsOf(deps);
}
function deleteChannel(deps: AdminDeps, id: string): void {
  createAlertStore(deps.ctx.db).deleteChannel(id);
}
