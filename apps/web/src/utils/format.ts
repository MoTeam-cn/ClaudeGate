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
  if (left < 60) return left + " " + t("common.minutes");
  if (left < 1440) return Math.round(left / 60) + " " + t("common.hours");
  /* 超过一天就别再报「91 小时」了，人是按天看的 */
  const days = Math.floor(left / 1440);
  const hours = Math.round((left - days * 1440) / 60);
  return days + " " + t("common.days") + (hours ? " " + hours + " " + t("common.hours") : "");
}

/** 「还剩 3 天 4 小时」/「已过期」——过期时不再硬拼「还剩」两个字 */
export function leftText(t: T, tsSec: number | null, now = Date.now()): string {
  const v = remainingText(t, tsSec, now);
  return v === t("accounts.expired") ? v : t("accounts.remaining") + " " + v;
}

export function expiresIn(t: T, tsSec: number | null, now = Date.now()): string {
  if (!tsSec) return "—";
  const left = Math.round((tsSec * 1000 - now) / 60000);
  if (left <= 0) return t("accounts.expired");
  const v = left < 60 ? left + " " + t("common.minutes") : Math.round(left / 60) + " " + t("common.hours");
  return t("accounts.expiresIn", { v });
}

/** 两位补零 */
function pad2(n: number): string {
  return n < 10 ? "0" + n : String(n);
}

/**
 * 完整时间：`2026-12-05 23:49:59`。
 *
 * 之前有个 withDate 开关、默认只给 `23:49:59` —— 5 小时窗口勉强够用，
 * 7 天窗口就完全没法看了（不知道是哪天）。额度窗口、重置时刻一律带上年月日。
 * 自己拼而不是 toLocaleString：后者在不同 locale 下会冒出「上午/下午」或不同分隔符，
 * 同一份数据在两台机器上长得不一样。
 */
export function fmtTime(ts: number, withSeconds = true): string {
  const d = new Date(ts);
  const date = d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
  const time = pad2(d.getHours()) + ":" + pad2(d.getMinutes());
  return withSeconds ? date + " " + time + ":" + pad2(d.getSeconds()) : date + " " + time;
}
