/**
 * 后端消息的多语言。
 *
 * 分工是这样的：
 *   · `code` 是**稳定的机器标识**（UNAUTHORIZED / INVALID_INPUT…），前端拿它查自己的词条
 *   · `msg` 是**给人和 curl 看的**，按 Accept-Language 本地化
 *
 * 前端一律用 code 显示，不直接渲染 msg —— 否则语言切换只对界面生效、
 * 接口报错仍是中文，用户会看到两种语言混在一屏。
 * 但 msg 仍然要本地化：curl、日志、非浏览器客户端只看到 msg。
 */
export type ApiLocale = "zh" | "en";

const MESSAGES: Record<ApiLocale, Record<string, string>> = {
  zh: {
    OK: "成功",
    UNAUTHORIZED: "未登录或会话已过期",
    FORBIDDEN: "没有权限",
    INVALID_INPUT: "参数不合法",
    BAD_KEY: "登录密钥无效",
    LOGIN_CHALLENGE: "登录凭证无效或已过期，请刷新页面重试",
    BAD_ORIGIN: "请求来源与面板不同源，已拒绝",
    BAD_JSON: "请求体不是合法 JSON",
    NOT_FOUND: "资源不存在",
    INTERNAL_ERROR: "服务器内部错误",
    CONFLICT: "操作冲突，请刷新后重试",
    TEMPLATE_NOT_FOUND: "模板不存在或产物缺失",
    TEMPLATE_BUILTIN: "内置模板不能删除",
    TEMPLATE_IN_USE: "正在使用的模板不能删除，先切到别的",
    REFRESH_EXPIRED: "登录已过期，请重新登录",
    REFRESH_REVOKED: "这个登录已被登出或密钥已更换，请重新登录",
    REFRESH_STALE: "这次续期来晚了，请刷新页面重试",
    REFRESH_REPLAY: "这个续期凭证已经被使用过，请重新登录",
    REFRESH_INVALID: "续期凭证无效，请重新登录",
    ACCOUNT_NOT_FOUND: "账号不存在",
    KEY_NOT_FOUND: "Key 不存在"
  },
  en: {
    OK: "OK",
    UNAUTHORIZED: "Not signed in, or the session has expired",
    FORBIDDEN: "Forbidden",
    INVALID_INPUT: "Invalid input",
    BAD_KEY: "Invalid sign-in key",
    LOGIN_CHALLENGE: "Sign-in credential is missing or expired — reload the page and try again",
    BAD_ORIGIN: "Cross-origin request rejected",
    BAD_JSON: "Request body is not valid JSON",
    NOT_FOUND: "Not found",
    INTERNAL_ERROR: "Internal server error",
    CONFLICT: "Conflict, please refresh and retry",
    TEMPLATE_NOT_FOUND: "Template not found or its build is missing",
    TEMPLATE_BUILTIN: "The built-in template cannot be deleted",
    TEMPLATE_IN_USE: "Cannot delete the template in use — switch to another first",
    REFRESH_EXPIRED: "Session expired — sign in again",
    REFRESH_REVOKED: "You were signed out or the key changed — sign in again",
    REFRESH_STALE: "This renewal came too late — reload the page",
    REFRESH_REPLAY: "This renewal credential was already used — sign in again",
    REFRESH_INVALID: "Invalid renewal credential — sign in again",
    ACCOUNT_NOT_FOUND: "Account not found",
    KEY_NOT_FOUND: "Key not found"
  }
};

/** core 里的错误码是 snake_case，转成大写作为对外 code */
export function toCode(raw: unknown): string {
  if (typeof raw !== "string" || !raw.trim()) return "INTERNAL_ERROR";
  const up = raw.trim().toUpperCase().replace(/[^A-Z0-9_]/g, "_");
  return up || "INTERNAL_ERROR";
}

/** 从 Accept-Language 里挑一个；只认 zh，其余归 en */
export function pickLocale(header: unknown): ApiLocale {
  const raw = typeof header === "string" ? header.toLowerCase() : "";
  if (!raw) return "zh";
  /* 按权重顺序看第一个能认的词；q=0 的跳过 */
  for (const part of raw.split(",")) {
    const tag = part.split(";")[0]?.trim() ?? "";
    if (!tag) continue;
    if (tag.startsWith("zh")) return "zh";
    if (tag.startsWith("en")) return "en";
  }
  return "zh";
}

/**
 * 取某条 code 的本地化文案。
 * 认不出的 code 就把 fallback 原样返回（通常是 core 处理器给的那句话）。
 */
export function msgFor(code: string, locale: ApiLocale, fallback?: string): string {
  const hit = MESSAGES[locale][code];
  if (hit) return hit;
  return fallback && fallback.trim() ? fallback : MESSAGES[locale].INTERNAL_ERROR ?? code;
}
