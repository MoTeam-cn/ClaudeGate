import { i18n } from "./index";

/**
 * 把接口返回的 `code` 翻成本地文案。
 *
 * 为什么不直接显示响应里的 `msg`：
 * 后端只按 Accept-Language 出一种语言，而用户可能在页面上切了语言；
 * 直接显示 msg 就会出现「界面是英文、报错是中文」。所以前端认 code。
 * 认不出的 code（后端新加的、或 core 透传的）才退回 msg。
 */
export function apiText(code: string, msg?: string): string {
  const key = "api." + code;
  const t = i18n.global.t as (k: string) => string;
  const te = i18n.global.te as (k: string) => boolean;
  if (te(key)) return t(key);
  return msg && msg.trim() ? msg : code;
}

/** 从任何异常里取出可显示的一句话 */
export function errorText(e: unknown): string {
  const ax = e as { code?: string; msg?: string; message?: string };
  if (ax && typeof ax.code === "string") return apiText(ax.code, ax.msg ?? ax.message);
  return ax?.message ?? String(e);
}

/** 从异常里取出 code（用于日志或分支判断） */
export function errorCode(e: unknown): string {
  const ax = e as { code?: string };
  return typeof ax?.code === "string" ? ax.code : "";
}
