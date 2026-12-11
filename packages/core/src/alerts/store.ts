import crypto from "node:crypto";

import { dbTable, gte, isNull } from "#core/store/orm/index";
import type { Database } from "#core/store/db";
import { defaultRules, type AlertChannel, type AlertEvent, type AlertKind, type AlertRule } from "#core/alerts/types";

/**
 * 规则的落库与读取。规则很少（十来条），不需要缓存。
 *
 * 走 ORM 而不是手写 SQL：这张表改过两次字段（加了 window_sec、cooldown_sec），
 * 每次改都要同步 5 条 SQL 的列清单。现在只改模型，查询跟着走。
 */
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

/** 数据库里的形状（列名带下划线），与对外类型分开 —— 转换点集中在这三个函数 */
interface RuleRow extends Record<string, unknown> {
  id: string;
  kind: string;
  enabled: number;
  threshold: number;
  window_sec: number;
  cooldown_sec: number;
  channel_id: string | null;
  created_at: number;
}

interface ChannelRow extends Record<string, unknown> {
  id: string;
  kind: string;
  url: string | null;
  headers: string | null;
  template: string | null;
  enabled: number;
  created_at: number;
}

interface EventRow extends Record<string, unknown> {
  id: string;
  rule_id: string;
  kind: string;
  fired_at: number;
  resolved_at: number | null;
  payload: string | null;
  notified: number;
  notify_error: string | null;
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

function nowSec(): number {
  return Math.floor(Date.now() / 1000);
}

export function createAlertStore(db: Database): AlertStore {
  const rules = dbTable<RuleRow>(db, "alert_rules");
  const channels = dbTable<ChannelRow>(db, "alert_channels");
  const events = dbTable<EventRow>(db, "alert_events");

  return {
    rules: () => rules.orderBy("created_at").find().map(toRule),

    saveRule(r) {
      const id = r.id ?? "rule_" + crypto.randomBytes(4).toString("hex");
      const cur = rules.where({ id }).first();
      if (cur) {
        rules.where({ id }).update({
          kind: r.kind ?? cur.kind,
          enabled: r.enabled === undefined ? cur.enabled : r.enabled ? 1 : 0,
          threshold: r.threshold ?? cur.threshold,
          window_sec: r.windowSec ?? cur.window_sec,
          cooldown_sec: r.cooldownSec ?? cur.cooldown_sec,
          channel_id: r.channelId === undefined ? cur.channel_id : r.channelId
        });
      } else {
        rules.insert({
          id,
          kind: r.kind ?? "pool_empty",
          enabled: r.enabled === false ? 0 : 1,
          threshold: r.threshold ?? 0,
          window_sec: r.windowSec ?? 600,
          cooldown_sec: r.cooldownSec ?? 1800,
          channel_id: r.channelId ?? null,
          created_at: nowSec()
        });
      }
      return toRule(rules.where({ id }).first()!);
    },

    deleteRule(id) {
      rules.where({ id }).remove();
    },

    channels: () => channels.orderBy("created_at").find().map(toChannel),

    saveChannel(c) {
      const id = c.id ?? "ch_" + crypto.randomBytes(4).toString("hex");
      const cur = channels.where({ id }).first();
      if (cur) {
        channels.where({ id }).update({
          url: c.url ?? cur.url,
          headers: c.headers === undefined ? cur.headers : c.headers,
          template: c.template === undefined ? cur.template : c.template,
          enabled: c.enabled === undefined ? cur.enabled : c.enabled ? 1 : 0
        });
      } else {
        channels.insert({
          id,
          kind: "webhook",
          url: c.url ?? "",
          headers: c.headers ?? null,
          template: c.template ?? null,
          enabled: c.enabled === false ? 0 : 1,
          created_at: nowSec()
        });
      }
      return toChannel(channels.where({ id }).first()!);
    },

    deleteChannel(id) {
      channels.where({ id }).remove();
    },

    events: (limit) => events.orderBy("fired_at", "desc").limit(limit).find().map(toEvent),

    recentEvent(ruleId, since) {
      const row = events
        .where({ rule_id: ruleId, fired_at: gte(since) })
        .orderBy("fired_at", "desc")
        .first();
      return row ? toEvent(row) : null;
    },

    openEvent(ruleId) {
      const row = events.where({ rule_id: ruleId, resolved_at: isNull() }).orderBy("fired_at", "desc").first();
      return row ? toEvent(row) : null;
    },

    addEvent(e) {
      const id = "ev_" + crypto.randomBytes(6).toString("hex");
      events.insert({
        id,
        rule_id: e.ruleId,
        kind: e.kind,
        fired_at: nowSec(),
        resolved_at: null,
        payload: e.payload,
        notified: 0,
        notify_error: null
      });
      return toEvent(events.where({ id }).first()!);
    },

    resolveEvent(id) {
      events.where({ id }).update({ resolved_at: nowSec() });
    },

    markNotified(id, error) {
      events.where({ id }).update({ notified: error ? 0 : 1, notify_error: error });
    },

    seed() {
      if (rules.count() > 0) return;
      for (const r of defaultRules()) {
        rules.insert({
          id: r.id,
          kind: r.kind,
          enabled: r.enabled ? 1 : 0,
          threshold: r.threshold,
          window_sec: r.windowSec,
          cooldown_sec: r.cooldownSec,
          channel_id: r.channelId,
          created_at: r.createdAt
        });
      }
    }
  };
}
