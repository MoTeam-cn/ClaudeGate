import type { Config, GatewayContext, Logger } from "#core/types";
import { L } from "#core/i18n/log";
import { requestRaw } from "../net/request.ts";

import type { AlertStore } from "./store.ts";
import { ALERT_LABELS, type AlertEvent, type AlertKind, type AlertRule } from "./types.ts";

/**
 * 告警引擎。
 *
 * 每分钟跑一次，按规则查最近窗口内的日志/状态，命中就发一条。
 * 三个必须有的行为：
 *   1. **冷却**  同一规则在 cooldownSec 内不重复发 —— 否则会变成骚扰
 *   2. **恢复**  条件消失时发一条「已恢复」，否则你不知道它什么时候好的
 *   3. **降级**  通道发不出去时记在事件上，不影响下一次评估
 */
export interface AlertEngineState {
  enabled: boolean;
  lastRunAt: number | null;
  lastError: string | null;
  open: number;
  fired24h: number;
}

export interface AlertEngine {
  start(): void;
  stop(): void;
  state(): AlertEngineState;
  /** 手动跑一轮（面板「立即检查」也能用） */
  evaluate(): Promise<AlertEvent[]>;
  /** 给一条通道发测试消息 */
  test(channelId: string): Promise<{ ok: boolean; error: string | null }>;
}

interface Sample {
  /** 这次规则命中了吗 */
  hit: boolean;
  /** 命中的现场，用于通知与面板 */
  detail: Record<string, unknown>;
}

export function createAlertEngine(ctx: GatewayContext, store: AlertStore): AlertEngine {
  const { cfg, log, db, accounts, scheduler } = ctx;
  let timer: NodeJS.Timeout | null = null;
  let lastRunAt: number | null = null;
  let lastError: string | null = null;
  /* 出站连续失败次数：守卫只报「最近一次结论」，连续性得自己数 */
  let egressFails = 0;

  const nowSec = (): number => Math.floor(Date.now() / 1000);

  /** 最近窗口内的失败统计 */
  function failures(windowSec: number): { total: number; errors: number; fivexx: number; byAccount: Array<{ id: string; label: string; errors: number }> } {
    const since = Date.now() - windowSec * 1000;
    const rows = db.raw
      .prepare(
        "SELECT account_id, account_label, status, outcome, COUNT(*) AS n FROM request_logs WHERE ts >= ? GROUP BY account_id, account_label, status, outcome"
      )
      .all(since) as unknown as Array<{ account_id: string | null; account_label: string | null; status: number | null; outcome: string; n: number }>;

    let total = 0;
    let errors = 0;
    let fivexx = 0;
    const acc = new Map<string, { id: string; label: string; errors: number }>();
    for (const r of rows) {
      total += r.n;
      const bad = r.outcome === "error";
      if (bad) errors += r.n;
      if (r.status !== null && r.status >= 500) fivexx += r.n;
      if (bad && r.account_id) {
        const cur = acc.get(r.account_id) ?? { id: r.account_id, label: r.account_label ?? r.account_id, errors: 0 };
        cur.errors += r.n;
        acc.set(r.account_id, cur);
      }
    }
    return { total, errors, fivexx, byAccount: [...acc.values()].sort((a, b) => b.errors - a.errors) };
  }

  function check(rule: AlertRule): Sample {
    switch (rule.kind) {
      case "pool_empty": {
        const snap = scheduler.snapshot();
        return { hit: snap.active === 0, detail: { active: snap.active, total: snap.accounts } };
      }
      case "account_streak": {
        const f = failures(rule.windowSec);
        const worst = f.byAccount[0];
        return {
          hit: !!worst && worst.errors >= rule.threshold,
          detail: worst ? { account: worst.label, errors: worst.errors, windowSec: rule.windowSec } : {}
        };
      }
      case "pool_error_rate": {
        const f = failures(rule.windowSec);
        /* 样本太小不算 —— 一个请求失败就是 100%，那是噪音 */
        if (f.total < 10) return { hit: false, detail: { total: f.total } };
        const rate = Math.round((f.errors / f.total) * 100);
        return { hit: rate >= rule.threshold, detail: { rate, total: f.total, errors: f.errors } };
      }
      case "upstream_5xx": {
        const f = failures(rule.windowSec);
        return { hit: f.fivexx >= rule.threshold, detail: { fivexx: f.fivexx, windowSec: rule.windowSec } };
      }
      case "quota_high": {
        const hot = accounts
          .list()
          .map((a) => {
            const windows = a.usage?.windows ?? {};
            let max = 0;
            for (const w of Object.values(windows)) {
              const v = typeof w.utilization === "number" ? w.utilization * 100 : 0;
              if (v > max) max = v;
            }
            return { label: a.label, pct: Math.round(max) };
          })
          .filter((a) => a.pct >= rule.threshold)
          .sort((a, b) => b.pct - a.pct);
        return { hit: hot.length > 0, detail: { accounts: hot.slice(0, 5) } };
      }
      case "egress_fail": {
        /*
         * 出站探测由 egress-guard 定时跑（默认 5 分钟一次）。这里读它的最近一次结论，
         * 连续「不 ok」的次数由本引擎自己累计 —— 守卫本身不记次数，而告警要的正是「连续」。
         */
        const g = ctx.egress ?? null;
        if (!g) return { hit: false, detail: {} };
        const cur = g.current();
        const bad = !cur || cur.verdict !== "ok";
        egressFails = bad ? egressFails + 1 : 0;
        return { hit: egressFails >= rule.threshold, detail: { consecutive: egressFails, verdict: cur?.verdict ?? "none" } };
      }
      default:
        return { hit: false, detail: {} };
    }
  }

  function message(rule: AlertRule, s: Sample, recovered: boolean): string {
    const label = ALERT_LABELS[rule.kind] ?? rule.kind;
    const head = recovered ? "已恢复：" + label : "告警：" + label;
    const parts: string[] = [head];
    for (const [k, v] of Object.entries(s.detail)) {
      parts.push(k + "=" + (typeof v === "object" ? JSON.stringify(v) : String(v)));
    }
    return parts.join(" · ");
  }

  async function send(channelId: string | null, text: string): Promise<{ ok: boolean; error: string | null }> {
    if (!channelId) {
      /* 没配通道就只落库 —— 面板上看得到，不会丢 */
      return { ok: true, error: null };
    }
    const ch = store.channels().find((c) => c.id === channelId);
    if (!ch || !ch.enabled || !ch.url) return { ok: false, error: "通道不存在或未启用" };

    let headers: Record<string, string> = { "content-type": "application/json" };
    if (ch.headers) {
      try {
        headers = { ...headers, ...(JSON.parse(ch.headers) as Record<string, string>) };
      } catch {
        /* 头写坏了不影响发消息 */
      }
    }
    const body = ch.template
      ? ch.template.replace(/\{\{text\}\}/g, text)
      : JSON.stringify({ text, msgtype: "text", text_content: text });

    try {
      const r = await requestRaw(ch.url, { cfg, method: "POST", headers, body, timeoutMs: 10000 });
      if (r.status >= 200 && r.status < 300) return { ok: true, error: null };
      return { ok: false, error: "HTTP " + r.status };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  async function evaluate(): Promise<AlertEvent[]> {
    const out: AlertEvent[] = [];
    const now = nowSec();
    for (const rule of store.rules()) {
      if (!rule.enabled) continue;
      let s: Sample;
      try {
        s = check(rule);
      } catch (e) {
        lastError = e instanceof Error ? e.message : String(e);
        continue;
      }

      const open = store.openEvent(rule.id);
      if (s.hit) {
        if (open) continue; /* 已经在告警中，不重复 */
        const recent = store.recentEvent(rule.id, now - rule.cooldownSec);
        if (recent && !recent.resolvedAt) continue;
        const ev = store.addEvent({ ruleId: rule.id, kind: rule.kind, payload: JSON.stringify(s.detail) });
        const sent = await send(rule.channelId, message(rule, s, false));
        store.markNotified(ev.id, sent.ok ? null : sent.error);
        if (!sent.ok) log.warn(L("alert.sendFailed", { kind: rule.kind, error: sent.error ?? "" }));
        out.push(ev);
      } else if (open) {
        store.resolveEvent(open.id);
        const sent = await send(rule.channelId, message(rule, s, true));
        if (!sent.ok) log.warn(L("alert.recoverFailed", { kind: rule.kind, error: sent.error ?? "" }));
      }
    }
    lastRunAt = now;
    return out;
  }

  function start(): void {
    store.seed();
    if (!cfg.alertEnabled) return;
    timer = setInterval(() => void evaluate().catch((e) => {
      lastError = e instanceof Error ? e.message : String(e);
    }), 60_000);
    timer.unref?.();
    /* 启动 30 秒后先跑一轮：重启后状态可能已经不对了 */
    setTimeout(() => void evaluate().catch(() => undefined), 30_000).unref?.();
  }

  function stop(): void {
    if (timer) clearInterval(timer);
    timer = null;
  }

  function state(): AlertEngineState {
    const openRows = db.raw
      .prepare("SELECT COUNT(*) AS n FROM alert_events WHERE resolved_at IS NULL")
      .get() as unknown as { n: number };
    const dayAgo = nowSec() - 86400;
    const dayRows = db.raw
      .prepare("SELECT COUNT(*) AS n FROM alert_events WHERE fired_at >= ?")
      .get(dayAgo) as unknown as { n: number };
    return { enabled: cfg.alertEnabled, lastRunAt, lastError, open: openRows.n, fired24h: dayRows.n };
  }

  return { start, stop, state, evaluate, test: (id) => send(id, "ClaudeGate 测试消息 · " + new Date().toISOString()) };
}
