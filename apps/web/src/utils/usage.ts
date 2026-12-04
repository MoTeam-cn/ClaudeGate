/**
 * 额度窗口 key → 短标签。
 *
 * 上游给的 key 是 five_hour / seven_day 这种，直接上屏没人看得懂，
 * 但全称又太长塞不进表格。统一在这里翻，表格和 tooltip 共用一份。
 */
const LABELS: Record<string, string> = {
  five_hour: "5h",
  fiveHour: "5h",
  "5h": "5h",
  seven_day: "7d",
  sevenDay: "7d",
  "7d": "7d",
  seven_day_opus: "7d Opus",
  seven_day_sonnet: "7d Sonnet",
  seven_day_oauth_apps: "7d OAuth"
};

export interface UsageWindowLike {
  utilization: number | null;
  resetsAt: number | null;
  scopeLabel?: string;
}

/** 标签优先用上游自报的 scopeLabel，没有才查表，最后兜底原 key */
export function usageLabel(key: string, w?: UsageWindowLike): string {
  return w?.scopeLabel || LABELS[key] || key;
}

/** 利用率 → 百分比整数（null 当 0 看） */
export function usagePct(w?: UsageWindowLike): number {
  return Math.min(100, Math.round((w?.utilization ?? 0) * 100));
}
