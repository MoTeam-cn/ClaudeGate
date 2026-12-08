/**
 * 额度窗口 key → 短标签。
 *
 * 上游两套形状都用：
 *   老：five_hour / seven_day / seven_day_opus …
 *   新：session / weekly_all / weekly_opus …（limits[] 里的 kind，还可能带 scope.display_name）
 * 直接上屏没人看得懂，全称又太长塞不进表格，所以统一归一化后再查表。
 *
 * 归一化：小写 + 去掉空格/下划线/连字符，这样 "weekly all" 与 "weekly_all" 是同一个键。
 */
const LABELS: Record<string, string> = {
  /* 5 小时窗口 */
  session: "5h",
  fivehour: "5h",
  "5h": "5h",
  /* 7 天窗口 */
  weekly: "7d",
  weeklyall: "7d",
  weeklyoverageincluded: "7d",
  sevenday: "7d",
  "7d": "7d",
  weeklyopus: "7d Opus",
  sevendayopus: "7d Opus",
  weeklysonnet: "7d Sonnet",
  sevendaysonnet: "7d Sonnet",
  weeklyoauthapps: "7d OAuth",
  sevendayoauthapps: "7d OAuth",
  /* Console Key 只有响应头里的限流窗口 —— 这几个要翻译，用 @ 标记 */
  inputtokens: "@winInput",
  outputtokens: "@winOutput",
  requests: "@winRequests",
  tokens: "token"
};

export interface UsageWindowLike {
  utilization: number | null;
  resetsAt: number | null;
  scopeLabel?: string;
}

function norm(s: string): string {
  return s.toLowerCase().replace(/[\s_-]+/g, "");
}

/**
 * 标签优先级：归一化后能查到的（key 或上游 display_name）→ 上游 scopeLabel → 原 key 去掉下划线。
 * 上游给的 display_name 有时本身就是 "weekly all" 这种英文，能查表就翻成 7d，查不到才原样用。
 */
export function usageLabel(key: string, w?: UsageWindowLike, t?: (k: string) => string): string {
  for (const cand of [key, w?.scopeLabel ?? ""]) {
    const hit = LABELS[norm(cand)];
    if (!hit) continue;
    /* @ 开头的是需要翻译的标签（输入/输出/请求），其余是 5h/7d 这种固定写法 */
    if (hit.startsWith("@")) return t ? t("usage." + hit.slice(1)) : key.replace(/_/g, " ");
    return hit;
  }
  return w?.scopeLabel || key.replace(/_/g, " ");
}

/** 利用率 → 百分比整数（null 当 0 看） */
export function usagePct(w?: UsageWindowLike): number {
  return Math.min(100, Math.round((w?.utilization ?? 0) * 100));
}

/**
 * 用量配色：60–80 黄，80 以上红，其余绿。
 *
 * 只在这里定义一份 —— 列表的 UsageBars 和详情弹窗的进度条以前各写一套阈值
 * （95/80 vs 85/60），同一份数据在两个地方颜色不一样。
 */
export function usageTone(pct: number): "success" | "warning" | "error" {
  if (pct >= 80) return "error";
  if (pct >= 60) return "warning";
  return "success";
}
