import type { Composer } from "vue-i18n";

/**
 * 时间与数字的显示。三个页面都要「多久以前 / 还剩多久 / 百分比」，
 * 以前每页各写一份，措辞也不统一。
 */

type T = Composer["t"];

export function timeAgo(t: T, ts: number | null, now = Date.now()): string {
  if (!ts) return t("overview.never");
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 60) return s + " " + t("common.seconds");
  if (s < 3600) return Math.round(s / 60) + " " + t("common.minutes");
  return Math.round(s / 3600) + " " + t("common.hours");
}

/** 剩余秒数 → mm:ss，用于冷却倒计时 */
export function countdown(untilMs: number, now = Date.now()): string {
  const left = Math.max(0, Math.round((untilMs - now) / 1000));
  const mm = Math.floor(left / 60);
  const ss = left % 60;
  return mm + ":" + String(ss).padStart(2, "0");
}

/** 距某个秒级时间戳还有多久 */
/** 只算「还剩多久」这一小段（7 小时 / 45 分钟），由调用方决定后面接什么话 */
export function remainingText(t: T, tsSec: number | null, now = Date.now()): string {
  if (!tsSec) return "—";
  const left = Math.round((tsSec * 1000 - now) / 60000);
  if (left <= 0) return t("accounts.expired");
  return left < 60 ? left + " " + t("common.minutes") : Math.round(left / 60) + " " + t("common.hours");
}

export function expiresIn(t: T, tsSec: number | null, now = Date.now()): string {
  if (!tsSec) return "—";
  const left = Math.round((tsSec * 1000 - now) / 60000);
  if (left <= 0) return t("accounts.expired");
  const v = left < 60 ? left + " " + t("common.minutes") : Math.round(left / 60) + " " + t("common.hours");
  return t("accounts.expiresIn", { v });
}

export function fmtTime(ts: number, withDate = false): string {
  const d = new Date(ts);
  return withDate
    ? d.toLocaleString(undefined, { hour12: false })
    : d.toLocaleTimeString(undefined, { hour12: false });
}
