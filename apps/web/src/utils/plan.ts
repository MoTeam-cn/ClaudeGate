/** 订阅档位的展示：上游给的字符串五花八门，统一成短标签 */

export type PlanTone = "default" | "info" | "success" | "warning" | "error";

const LABELS: Record<string, string> = {
  free: "Free",
  pro: "Pro",
  max: "Max",
  "max-5x": "Max 5×",
  ultra: "Ultra",
  team: "Team",
  "team-premium": "Team",
  enterprise: "Enterprise"
};

/** 归一化：上游可能给 claude_max / MAX / max_20x 这类写法 */
export function normalizePlan(raw: string | null | undefined): string {
  const v = String(raw ?? "").trim().toLowerCase();
  if (!v) return "";
  const cleaned = v.replace(/^claude[_-]/, "").replace(/[_-]?plan$/, "");
  if (LABELS[cleaned]) return cleaned;
  if (cleaned.startsWith("max")) return "max";
  if (cleaned.startsWith("team")) return "team";
  if (cleaned.startsWith("ultra")) return "ultra";
  if (cleaned.startsWith("pro")) return "pro";
  if (cleaned.startsWith("enterprise")) return "enterprise";
  if (cleaned.startsWith("free")) return "free";
  return cleaned;
}

export function planLabel(raw: string | null | undefined): string {
  const k = normalizePlan(raw);
  if (!k) return "";
  return LABELS[k] ?? k.charAt(0).toUpperCase() + k.slice(1);
}

/** 档位配色：越贵的档位越显眼，但只用 naive 的语义色，不自己调色 */
export function planTone(raw: string | null | undefined): PlanTone {
  const k = normalizePlan(raw);
  if (k === "ultra") return "error";
  if (k === "max") return "warning";
  if (k === "pro") return "info";
  if (k === "team" || k === "enterprise") return "success";
  return "default";
}
