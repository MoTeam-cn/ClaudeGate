/** 告警的规则、通道、事件形状 */

export type AlertKind =
  | "pool_empty"        // 号池可用数归零
  | "account_streak"    // 单号连续失败
  | "pool_error_rate"   // 全池失败率过高
  | "upstream_5xx"      // 上游持续 5xx
  | "quota_high"        // 额度将耗尽
  | "egress_fail";      // 出站（代理）探测连续失败

export interface AlertRule {
  id: string;
  kind: AlertKind;
  enabled: boolean;
  /** 阈值：不同 kind 含义不同（次数 / 百分比） */
  threshold: number;
  /** 观察窗口（秒） */
  windowSec: number;
  /** 冷却（秒）：同一规则在这段时间内不重复发 */
  cooldownSec: number;
  channelId: string | null;
  createdAt: number;
}

export type ChannelKind = "webhook";

export interface AlertChannel {
  id: string;
  kind: ChannelKind;
  url: string;
  /** 额外请求头，JSON 字符串 */
  headers: string | null;
  /** 消息模板；空则用默认的通用形状 */
  template: string | null;
  enabled: boolean;
  createdAt: number;
}

export interface AlertEvent {
  id: string;
  ruleId: string;
  kind: AlertKind;
  firedAt: number;
  resolvedAt: number | null;
  /** 触发时的现场快照（JSON） */
  payload: string | null;
  notified: boolean;
  notifyError: string | null;
}

/** 规则的人话描述（面板与通知都用同一份） */
export const ALERT_LABELS: Record<AlertKind, string> = {
  pool_empty: "号池没有可用账号",
  account_streak: "账号连续失败",
  pool_error_rate: "全池失败率过高",
  upstream_5xx: "上游持续 5xx",
  quota_high: "额度即将耗尽",
  egress_fail: "出站（代理）探测失败"
};

/** 内置默认规则：开箱就有兜底，用户可以改阈值或关掉 */
export function defaultRules(now = Date.now()): AlertRule[] {
  const base = { enabled: true, channelId: null, createdAt: now };
  return [
    { id: "pool_empty", kind: "pool_empty", threshold: 0, windowSec: 60, cooldownSec: 1800, ...base },
    { id: "account_streak", kind: "account_streak", threshold: 3, windowSec: 300, cooldownSec: 1800, ...base },
    { id: "pool_error_rate", kind: "pool_error_rate", threshold: 50, windowSec: 600, cooldownSec: 1800, ...base },
    { id: "upstream_5xx", kind: "upstream_5xx", threshold: 5, windowSec: 600, cooldownSec: 1800, ...base },
    { id: "quota_high", kind: "quota_high", threshold: 90, windowSec: 0, cooldownSec: 3600, ...base },
    { id: "egress_fail", kind: "egress_fail", threshold: 3, windowSec: 900, cooldownSec: 1800, ...base }
  ];
}
