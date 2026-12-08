import crypto from "node:crypto";

import type { Database } from "#core/store/db";
import { defaultRules, type AlertChannel, type AlertEvent, type AlertKind, type AlertRule } from "./types.ts";

/** 规则的落库与读取。规则很少（十来条），不需要缓存 */
export interface AlertStore {
  rules(): AlertRule[];
  saveRule(r: Partial<AlertRule> & { id?: string }): AlertRule;
  deleteRule(id: string): void;
  channels(): AlertChannel[];
  saveChannel(c: Partial<AlertChannel> & { id?: string }): AlertChannel;
  deleteChannel(id: string): void;
  events(limit: number): AlertEvent[];
  /** 同一规则在冷却期内有没有刚发过 */
  recentEvent(ruleId: string, since: number): AlertEvent | null;
  /** 这条规则当前有没有「未恢复」的事件 */
  openEvent(ruleId: string): AlertEvent | null;
  addEvent(e: { ruleId: string; kind: AlertKind; payload: string | null }): AlertEvent;
  resolveEvent(id: string): void;
  markNotified(id: string, error: string | null): void;
  /** 首次启动时把默认规则写进去 */
  seed(): void;
}

interface RuleRow {
  id: string; kind: string; enabled: number; threshold: number;
  window_sec: number; cooldown_sec: number; channel_id: string | null; created_at: number;
}
interface ChannelRow {
  id: string; kind: string; url: string | null; headers: string | null;
  template: string | null; enabled: number; created_at: number;
}
interface EventRow {
  id: string; rule_id: string; kind: string; fired_at: number; resolved_at: number | null;
  payload: string | null; notified: number; notify_error: string | null;
}

function toRule(r: RuleRow): AlertRule {
  return {
    id: r.id,
    kind: r.kind as AlertKind,
    enabled: !!r.enabled,
    threshold: r.threshold,
    windowSec: r.window_sec,
    cooldownSec: r.cooldown_sec,
    channelId: r.channel_id,
    createdAt: r.created_at
  };
}

function toChannel(c: ChannelRow): AlertChannel {
  return {
    id: c.id,
    kind: "webhook",
    url: c.url ?? "",
    headers: c.headers,
    template: c.template,
    enabled: !!c.enabled,
    createdAt: c.created_at
  };
}

function toEvent(e: EventRow): AlertEvent {
  return {
    id: e.id,
    ruleId: e.rule_id,
    kind: e.kind as AlertKind,
    firedAt: e.fired_at,
    resolvedAt: e.resolved_at,
    payload: e.payload,
    notified: !!e.notified,
    notifyError: e.notify_error
  };
}

export function createAlertStore(db: Database): AlertStore {
  const raw = db.raw;

  return {
    rules: () =>
      (raw.prepare("SELECT * FROM alert_rules ORDER BY created_at").all() as unknown as RuleRow[]).map(toRule),

    saveRule(r) {
      const id = r.id ?? "rule_" + crypto.randomBytes(4).toString("hex");
      const existing = raw.prepare("SELECT * FROM alert_rules WHERE id = ?").get(id) as unknown as RuleRow | undefined;
      if (existing) {
        raw.prepare(
          "UPDATE alert_rules SET kind = ?, enabled = ?, threshold = ?, window_sec = ?, cooldown_sec = ?, channel_id = ? WHERE id = ?"
        ).run(
          r.kind ?? existing.kind,
          r.enabled === undefined ? existing.enabled : r.enabled ? 1 : 0,
          r.threshold ?? existing.threshold,
          r.windowSec ?? existing.window_sec,
          r.cooldownSec ?? existing.cooldown_sec,
          r.channelId === undefined ? existing.channel_id : r.channelId,
          id
        );
      } else {
        raw.prepare(
          "INSERT INTO alert_rules (id, kind, enabled, threshold, window_sec, cooldown_sec, channel_id, created_at) VALUES (?,?,?,?,?,?,?,?)"
        ).run(
          id,
          r.kind ?? "pool_empty",
          r.enabled === false ? 0 : 1,
          r.threshold ?? 0,
          r.windowSec ?? 600,
          r.cooldownSec ?? 1800,
          r.channelId ?? null,
          Math.floor(Date.now() / 1000)
        );
      }
      return toRule(raw.prepare("SELECT * FROM alert_rules WHERE id = ?").get(id) as unknown as RuleRow);
    },

    deleteRule(id) {
      raw.prepare("DELETE FROM alert_rules WHERE id = ?").run(id);
    },

    channels: () =>
      (raw.prepare("SELECT * FROM alert_channels ORDER BY created_at").all() as unknown as ChannelRow[]).map(toChannel),

    saveChannel(c) {
      const id = c.id ?? "ch_" + crypto.randomBytes(4).toString("hex");
      const existing = raw.prepare("SELECT * FROM alert_channels WHERE id = ?").get(id) as unknown as ChannelRow | undefined;
      if (existing) {
        raw.prepare("UPDATE alert_channels SET url = ?, headers = ?, template = ?, enabled = ? WHERE id = ?").run(
          c.url ?? existing.url,
          c.headers === undefined ? existing.headers : c.headers,
          c.template === undefined ? existing.template : c.template,
          c.enabled === undefined ? existing.enabled : c.enabled ? 1 : 0,
          id
        );
      } else {
        raw.prepare(
          "INSERT INTO alert_channels (id, kind, url, headers, template, enabled, created_at) VALUES (?,?,?,?,?,?,?)"
        ).run(id, "webhook", c.url ?? "", c.headers ?? null, c.template ?? null, c.enabled === false ? 0 : 1, Math.floor(Date.now() / 1000));
      }
      return toChannel(raw.prepare("SELECT * FROM alert_channels WHERE id = ?").get(id) as unknown as ChannelRow);
    },

    deleteChannel(id) {
      raw.prepare("DELETE FROM alert_channels WHERE id = ?").run(id);
    },

    events(limit) {
      return (
        raw.prepare("SELECT * FROM alert_events ORDER BY fired_at DESC LIMIT ?").all(limit) as unknown as EventRow[]
      ).map(toEvent);
    },

    recentEvent(ruleId, since) {
      const row = raw
        .prepare("SELECT * FROM alert_events WHERE rule_id = ? AND fired_at >= ? ORDER BY fired_at DESC LIMIT 1")
        .get(ruleId, since) as unknown as EventRow | undefined;
      return row ? toEvent(row) : null;
    },

    openEvent(ruleId) {
      const row = raw
        .prepare("SELECT * FROM alert_events WHERE rule_id = ? AND resolved_at IS NULL ORDER BY fired_at DESC LIMIT 1")
        .get(ruleId) as unknown as EventRow | undefined;
      return row ? toEvent(row) : null;
    },

    addEvent(e) {
      const id = "ev_" + crypto.randomBytes(6).toString("hex");
      raw.prepare(
        "INSERT INTO alert_events (id, rule_id, kind, fired_at, resolved_at, payload, notified) VALUES (?,?,?,?,NULL,?,0)"
      ).run(id, e.ruleId, e.kind, Math.floor(Date.now() / 1000), e.payload);
      return toEvent(raw.prepare("SELECT * FROM alert_events WHERE id = ?").get(id) as unknown as EventRow);
    },

    resolveEvent(id) {
      raw.prepare("UPDATE alert_events SET resolved_at = ? WHERE id = ?").run(Math.floor(Date.now() / 1000), id);
    },

    markNotified(id, error) {
      raw.prepare("UPDATE alert_events SET notified = ?, notify_error = ? WHERE id = ?").run(error ? 0 : 1, error, id);
    },

    seed() {
      const n = raw.prepare("SELECT COUNT(*) AS n FROM alert_rules").get() as unknown as { n: number };
      if (n.n > 0) return;
      for (const r of defaultRules()) {
        raw.prepare(
          "INSERT INTO alert_rules (id, kind, enabled, threshold, window_sec, cooldown_sec, channel_id, created_at) VALUES (?,?,?,?,?,?,?,?)"
        ).run(r.id, r.kind, r.enabled ? 1 : 0, r.threshold, r.windowSec, r.cooldownSec, r.channelId, r.createdAt);
      }
    }
  };
}
