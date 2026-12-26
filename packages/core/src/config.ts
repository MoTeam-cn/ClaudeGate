import path from "node:path";
import { PROD, DEFAULT_SCOPES, GUARD_MODES, OAUTH_MODES, BORINGSSL_CIPHERS, USER_ID_MODES, TRANSPORT_MODES, DEVICE_ID_MODES } from "#core/constants";
import { num, bool, stripSlash } from "#core/utils";
import { parseModelLimits } from "#core/model-limits";
import type { Config, GuardMode, OAuthMode, LogLevel, LogLocale, StegoMode, ReqIdMode, DeviceIdMode } from "#core/types";

const LOG_LEVELS: readonly LogLevel[] = ["debug", "info", "warn", "error"];
const STEGO_MODES: readonly StegoMode[] = ["block", "strip", "log", "off"];
const REQ_ID_MODES: readonly ReqIdMode[] = ["error", "always", "off"];
const CONTEXT_GUARDS: readonly string[] = ["block", "log", "off"];
const IDENTITY_MODES: readonly string[] = ["block", "log", "off"];

type Env = Record<string, string | undefined>;

/**
 * 决定读哪个 .env。
 *   CG_ENV_FILE 未设 -> 工作目录的 .env
 *   CG_ENV_FILE 为空串 -> 完全不读也不写（测试用这个，免得往仓库里写 .env）
 *   CG_ENV_FILE 有值 -> 用它
 */
export function resolveEnvFilePath(env: Env): string {
  const raw = env.CG_ENV_FILE;
  if (raw !== undefined && String(raw).trim() === "") return "";
  if (raw !== undefined) return path.resolve(String(raw).trim());
  return path.resolve(process.cwd(), ".env");
}

/**
 * 出站 TLS 套件列表。
 * 默认按 BoringSSL（真 Claude Code 用的那份）发，缩掉 Node 默认多出来的 35 个老套件 ——
 * 套件列表是 TLS 指纹里权重最大的一段。
 * 传 default / node / off 表示退回 Node 自带默认。
 */
function resolveTlsCiphers(raw: string | undefined): string {
  if (raw === undefined || raw.trim() === "") return BORINGSSL_CIPHERS;
  const t = raw.trim().toLowerCase();
  if (t === "default" || t === "node" || t === "off") return "";
  return raw;
}

/** 取第一个非空的代理变量：UPSTREAM_PROXY 优先，其次标准变量 */
function firstNonEmpty(values: Array<string | undefined>): string {
  for (const v of values) {
    const s = String(v ?? "").trim();
    if (s) return s;
  }
  return "";
}

export function loadConfig(env: Env): Config {
  const rawMode = String(env.GUARD_MODE ?? "strict").toLowerCase();
  /** 请求头规范集合的施加方式；非法值退回 canonical（默认最稳的那个） */
function headerModeOf(raw: unknown): "canonical" | "union" | "off" {
  const v = String(raw ?? "union").toLowerCase();
  return v === "canonical" || v === "off" ? v : "union";
}

const guardMode: GuardMode = (GUARD_MODES as readonly string[]).includes(rawMode)
    ? (rawMode as GuardMode)
    : "strict";

  const rawOAuth = String(env.OAUTH_MODE ?? "claude_ai").toLowerCase();
  const oauthMode: OAuthMode = (OAUTH_MODES as readonly string[]).includes(rawOAuth)
    ? (rawOAuth as OAuthMode)
    : "claude_ai";

  const rawStego = String(env.STEGO_MODE ?? "block").toLowerCase();
  const stegoMode: StegoMode = (STEGO_MODES as readonly string[]).includes(rawStego)
    ? (rawStego as StegoMode)
    : "block";

  const rawReqId = String(env.REQ_ID_IN_RESPONSE ?? "error").toLowerCase();
  const reqIdInResponse: ReqIdMode = (REQ_ID_MODES as readonly string[]).includes(rawReqId)
    ? (rawReqId as ReqIdMode)
    : "error";

  /* device_id 分配方式。写错的写法退回 per-account（保持原行为，不悄悄换成共享） */
  const rawDeviceMode = String(env.DEVICE_ID_MODE ?? "per-account").toLowerCase();
  const deviceIdMode: DeviceIdMode = (DEVICE_ID_MODES as readonly string[]).includes(rawDeviceMode)
    ? (rawDeviceMode.startsWith("shared") ? "shared" : "per-account")
    : "per-account";

  const rawLog = String(env.LOG_LEVEL ?? "info").toLowerCase();
  /* 日志语言：默认跟仓库语言一致（中文） */
  const LOG_LOCALES = ["zh-CN", "en-US"] as const;
  const rawLogLocale = String(env.LOG_LOCALE ?? "zh-CN").trim();
  const logLocale: LogLocale = (LOG_LOCALES as readonly string[]).includes(rawLogLocale)
    ? (rawLogLocale as LogLocale)
    : rawLogLocale.toLowerCase().startsWith("en") ? "en-US" : "zh-CN";

  const logLevel: LogLevel = (LOG_LEVELS as readonly string[]).includes(rawLog)
    ? (rawLog as LogLevel)
    : "info";

  const rawCtxGuard = String(env.CONTEXT_GUARD ?? "block").toLowerCase();
  const contextGuard: Config["contextGuard"] = (CONTEXT_GUARDS as readonly string[]).includes(rawCtxGuard)
    ? (rawCtxGuard as Config["contextGuard"])
    : "block";
  const headroomRaw = Number(env.CONTEXT_HEADROOM ?? "0.1");
  const contextHeadroom =
    Number.isFinite(headroomRaw) && headroomRaw >= 0 && headroomRaw <= 1 ? headroomRaw : 0.1;

  /* 令牌巡检：默认开、每 60 秒扫一遍、剩余不足 10 分钟就提前刷 */
  const tokenAutoRefresh = String(env.TOKEN_AUTO_REFRESH ?? "on").toLowerCase() !== "off";
  const tokenRefreshIntervalSec = Math.max(15, Math.min(3600, num(env.TOKEN_REFRESH_INTERVAL_SEC, 60)));
  const tokenRefreshLeadSec = Math.max(60, Math.min(24 * 3600, num(env.TOKEN_REFRESH_LEAD_SEC, 600)));

  /* 额度轮询：默认开、15 分钟一轮。查额度是真实上游请求，间隔太密会自己吃自己的额度 */
  const usageAutoRefresh = String(env.USAGE_AUTO_REFRESH ?? "on").toLowerCase() !== "off";
  const usageRefreshIntervalSec = Math.max(60, Math.min(24 * 3600, num(env.USAGE_REFRESH_INTERVAL_SEC, 900)));

  /* 请求签名：默认开。warn 便于灰度 —— 只记日志不拦。 */
  const rawSign = String(env.SIGN_MODE ?? "on").toLowerCase();
  const signMode: Config["signMode"] = rawSign === "off" || rawSign === "warn" ? rawSign : "on";

  /*
   * 认证失败风控。默认开：
   *   · 同 IP 5 分钟内失败 10 次 → 封 15 分钟，再犯翻倍（上限 24 小时）
   *   · 全站 60 秒内失败 300 次 → 全站熔断 60 秒（防换 IP 的分布式爆破）
   * 设 AUTH_GUARD=off 退回「永远 401」的旧行为。
   */
  const authGuard = String(env.AUTH_GUARD ?? "on").toLowerCase() !== "off";
  const authGuardMaxFails = Math.max(1, Math.min(10000, num(env.AUTH_GUARD_MAX_FAILS, 10)));
  const authGuardWindowSec = Math.max(1, Math.min(86400, num(env.AUTH_GUARD_WINDOW_SEC, 300)));
  const authGuardBlockSec = Math.max(1, Math.min(7 * 86400, num(env.AUTH_GUARD_BLOCK_SEC, 900)));
  const authGuardMaxBlockSec = Math.max(
    authGuardBlockSec,
    Math.min(7 * 86400, num(env.AUTH_GUARD_MAX_BLOCK_SEC, 86400))
  );
  const authGuardGlobalFails = Math.max(0, Math.min(1000000, num(env.AUTH_GUARD_GLOBAL_FAILS, 300)));
  const authGuardGlobalWindowSec = Math.max(1, Math.min(86400, num(env.AUTH_GUARD_GLOBAL_WINDOW_SEC, 60)));
  const authGuardGlobalBlockSec = Math.max(1, Math.min(86400, num(env.AUTH_GUARD_GLOBAL_BLOCK_SEC, 60)));

  const rawIdentity = String(env.IDENTITY_MODE ?? "block").toLowerCase();
  const identityMode: Config["identityMode"] = (IDENTITY_MODES as readonly string[]).includes(rawIdentity)
    ? (rawIdentity as Config["identityMode"])
    : "block";

  const cfg: Config = {
    port: num(env.PORT, 8080),
    host: env.HOST ?? "0.0.0.0",
    publicUrl: stripSlash(env.PUBLIC_URL ?? ""),
    upstreamRetries: Math.max(1, Math.min(10, num(env.UPSTREAM_RETRIES, 3))),
    attributionHeader: String(env.ATTRIBUTION_HEADER ?? "on").toLowerCase() !== "off",
    attributionEntrypoint: env.CLAUDE_CODE_ENTRYPOINT ?? "cli",
    modelLimits: parseModelLimits(env.MODEL_LIMITS),
    contextGuard,
    contextHeadroom,
    identityMode,
    tokenAutoRefresh,
    tokenRefreshIntervalSec,
    tokenRefreshLeadSec,
    usageAutoRefresh,
    usageRefreshIntervalSec,
    signMode,
    authGuard,
    authGuardMaxFails,
    authGuardWindowSec,
    authGuardBlockSec,
    authGuardMaxBlockSec,
    authGuardGlobalFails,
    authGuardGlobalWindowSec,
    authGuardGlobalBlockSec,
    imageMaxTokens: Math.max(1, num(env.IMAGE_MAX_TOKENS, 1600)),
    dataDir: path.resolve(env.DATA_DIR ?? "./data"),
    secret: env.SECRET ?? "",

    panelPath: normalizePanelPath(env.PANEL_PATH),
    panelRootRedirect: bool(env.PANEL_ROOT_REDIRECT, false),

    /* 价目表：默认 6 小时拉一次；给了 PRICING_URLS 就只用给的那些 */
    pricingUrls: splitList(env.PRICING_URLS),
    pricingRefreshSec: Math.max(0, num(env.PRICING_REFRESH_SEC, 21600)),
    pricingStrict: bool(env.PRICING_STRICT, false),

    alertEnabled: bool(env.ALERT_ENABLED, false),
    alertWebhookUrl: (env.ALERT_WEBHOOK_URL ?? "").trim(),
    alertCooldownSec: Math.max(60, num(env.ALERT_COOLDOWN_SEC, 1800)),

    backupEnabled: bool(env.BACKUP_ENABLED, true),
    backupHour: Math.min(23, Math.max(0, num(env.BACKUP_HOUR, 4))),
    backupKeep: Math.min(30, Math.max(1, num(env.BACKUP_KEEP, 3))),
    sqliteSync: String(env.SQLITE_SYNC ?? "full").toLowerCase() === "normal" ? "normal" : "full",

    upstreamBase: stripSlash(env.UPSTREAM_BASE ?? PROD.BASE_API_URL),
    upstreamProxy: firstNonEmpty([
    env.UPSTREAM_PROXY,
    env.ALL_PROXY,
    env.all_proxy,
    env.HTTPS_PROXY,
    env.https_proxy,
    env.HTTP_PROXY,
    env.http_proxy,
    env.SOCKS5_PROXY,
    env.socks5_proxy,
    env.SOCKS_PROXY,
    env.socks_proxy
  ]),
    transport: (TRANSPORT_MODES as readonly string[]).includes(String(env.TRANSPORT ?? "auto").toLowerCase())
      ? (String(env.TRANSPORT ?? "auto").toLowerCase() as Config["transport"])
      : "auto",
    deviceIdMode,
    /* 面板数据库页默认只读：能写库等于能伪造 API Key */
    panelDbWrite: bool(env.PANEL_DB_WRITE, false),
    panelDbRowLimit: num(env.PANEL_DB_ROW_LIMIT, 1000),
    /* 文件预览的文档根；容器里通常没有 docs，列根时会标成不可用 */
    docsDir: env.DOCS_DIR ?? path.resolve(process.cwd(), "docs"),
    /* 会话静默 6 小时才换新：长对话中途不硬切，一个 ID 也不会用上半年 */
    sessionIdTtlSec: num(env.SESSION_ID_TTL_SEC, 21600),
    poolStrategy: ((env.POOL_STRATEGY ?? "sticky").trim() === "balanced" ? "balanced" : "sticky"),
    /* 30 秒 ~ 24 小时；太短就是每笔换号，那不如直接用 balanced 反而不稳 */
    poolStickySec: Math.min(86400, Math.max(30, num(env.POOL_STICKY_SEC, 1800))),
    rewriteUserId: (USER_ID_MODES as readonly string[]).includes(String(env.REWRITE_USER_ID ?? "device").toLowerCase())
      ? (String(env.REWRITE_USER_ID ?? "device").toLowerCase() as Config["rewriteUserId"])
      : "device",
    tlsMin: env.TLS_MIN ?? "TLSv1.2",
    tlsCiphers: resolveTlsCiphers(env.TLS_CIPHERS),
    tlsMax: env.TLS_MAX ?? "TLSv1.3",
    upstreamAlpn: env.UPSTREAM_ALPN ?? "http/1.1",
    upstreamTimeoutMs: num(env.UPSTREAM_TIMEOUT_MS, 600000),
    upstreamMaxSockets: num(env.UPSTREAM_MAX_SOCKETS, 64),

    maxBodyBytes: num(env.MAX_BODY_BYTES, 32 * 1024 * 1024),
    shutdownGraceMs: num(env.SHUTDOWN_GRACE_MS, 5000),

    guardMode,
    /* 只要求「表明自己是 Claude Code」的两个头。
       anthropic-version / x-claude-code-session-id 由网关自己补 —— 见 guard.ts 里的说明 */
      guardRequire: String(env.GUARD_REQUIRE ?? "user-agent,x-app")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
    injectMissing: bool(env.INJECT_MISSING, false),
    /* 请求头规范集合：canonical=beta 统一（最稳）/ union=并集（不丢功能）/ off */
    headerMode: headerModeOf(env.HEADER_MODE),   /* 默认 union，见 canonical.ts */

    stegoMode,
    reqIdInResponse,

    trustProxy: bool(env.TRUST_PROXY, true),
    adminToken: env.ADMIN_TOKEN ?? "",
    adminSecret: env.ADMIN_SECRET ?? "",
    /* 由 createGateway 用 resolveEnvFilePath 覆盖；这里先给个默认 */
    envFile: "",
    tokenTtlDays: num(env.TOKEN_TTL_DAYS, 365),

    oauthMode,
    oauthClientId: env.OAUTH_CLIENT_ID ?? "",
    oauthScopes: String(env.OAUTH_SCOPES ?? "").split(/[ ,]+/).filter(Boolean),
    oauthAuthorizeUrl: env.OAUTH_AUTHORIZE_URL ?? "",
    oauthTokenUrl: env.OAUTH_TOKEN_URL ?? "",
    oauthManualRedirect: env.OAUTH_MANUAL_REDIRECT ?? PROD.MANUAL_REDIRECT_URL,
    oauthRolesUrl: env.OAUTH_ROLES_URL ?? PROD.ROLES_URL,
    oauthProfileUrl: env.OAUTH_PROFILE_URL ?? PROD.PROFILE_URL,
    ipCheckUrl: env.IP_CHECK_URL ?? PROD.IP_CHECK_URL,
    modelCatalogUrl: env.MODEL_CATALOG_URL ?? PROD.MODEL_CATALOG_URL,
    modelCatalogTtlMs: Number(env.MODEL_CATALOG_TTL_MS ?? 6 * 3600 * 1000),
    modelValidation: String(env.MODEL_VALIDATION ?? "strict").toLowerCase() === "off" ? "off" : "strict",
    /* 逗号/空格/换行分隔都认。部署级底座，跟面板里勾掉的取并集 */
    modelDisabled: String(env.MODEL_DISABLED ?? "")
      .split(/[,\s]+/)
      .map((x) => x.trim())
      .filter(Boolean),
    /* 默认 block：代理没生效就直接不让起。设 IP_CHECK=off 关掉 */
    ipCheckMode: ((): "off" | "warn" | "block" => {
      const raw = String(env.IP_CHECK ?? "block").trim().toLowerCase();
      return raw === "off" || raw === "warn" ? (raw as "off" | "warn") : "block";
    })(),
    apiKeyUrl: env.API_KEY_URL ?? PROD.API_KEY_URL,

    defaultModel: env.DEFAULT_MODEL ?? "claude-sonnet-5",
    maxTokensDefault: num(env.MAX_TOKENS_DEFAULT, 8192),
    logLocale,
    logLevel
  };

  if (!cfg.oauthClientId) {
    cfg.oauthClientId = cfg.oauthMode === "design" ? PROD.DESIGN_CLIENT_ID : PROD.CLIENT_ID;
  }
  if (!cfg.oauthScopes.length) cfg.oauthScopes = [...DEFAULT_SCOPES];
  if (!cfg.oauthAuthorizeUrl) {
    cfg.oauthAuthorizeUrl = cfg.oauthMode === "console" ? PROD.CONSOLE_AUTHORIZE_URL : PROD.CLAUDE_AI_AUTHORIZE_URL;
  }
  if (!cfg.oauthTokenUrl) cfg.oauthTokenUrl = PROD.TOKEN_URL;

  return cfg;
}

/**
 * 控制台路径归一化。
 *
 * 规则：必须以 / 开头、没有结尾斜杠、每段只允许 [A-Za-z0-9._~-]、不许出现 . 和 ..。
 * 不合规就退回 /panel —— 与其带着一个能逃出根目录的路径起服务，不如用默认值，
 * 但要能在启动日志里看出来（见 configWarnings）。
 */
export function normalizePanelPath(raw: string | undefined): string {
  const s = String(raw ?? "").trim();
  if (!s) return "/panel";
  const withSlash = s.startsWith("/") ? s : "/" + s;
  const trimmed = withSlash.replace(/\/+$/, "");
  if (!trimmed) return "/panel";
  const segs = trimmed.split("/").filter(Boolean);
  if (!segs.length) return "/panel";
  for (const seg of segs) {
    if (seg === "." || seg === "..") return "/panel";
    if (!/^[A-Za-z0-9._~-]{1,64}$/.test(seg)) return "/panel";
  }
  return "/" + segs.join("/");
}

/** 逗号/换行/空白分隔的列表环境变量 */
function splitList(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(/[\s,]+/)
    .map((x) => x.trim())
    .filter(Boolean);
}

export function configWarnings(cfg: Config): string[] {
  const w: string[] = [];
  if (cfg.panelPath !== "/panel") {
    w.push("控制台挂在 " + cfg.panelPath + "（/ 不跳转，位置不会自己暴露）");
  }
  if (cfg.panelRootRedirect) {
    w.push("PANEL_ROOT_REDIRECT=on：访问 / 会 302 到 " + cfg.panelPath + "，等于公开入口位置");
  }
  if (cfg.guardMode === "off") w.push("GUARD_MODE=off：任何客户端都能调用，建议只在调试时使用");
  if (!cfg.publicUrl) w.push("PUBLIC_URL 未设置：首页展示的接入地址会退回本机端口");
  if (cfg.injectMissing && cfg.guardMode === "strict") {
    w.push("INJECT_MISSING=true 且 GUARD_MODE=strict：注入后必然通过，等同于放宽守卫，建议改 GUARD_MODE=lenient");
  }
  return w;
}

/**
 * 把面板里保存的设置应用到运行中的 Config。
 * 只覆盖那几项可热改的策略，其它仍然只认 .env。
 */
export function applyRuntimeSettings(cfg: Config, patch: Record<string, string>): void {
  const guard = patch.guardMode;
  if (guard && (["strict", "lenient", "off"] as string[]).includes(guard)) cfg.guardMode = guard as GuardMode;

  const stego = patch.stegoMode;
  if (stego && (["block", "strip", "log", "off"] as string[]).includes(stego)) cfg.stegoMode = stego as StegoMode;

  const reqId = patch.reqIdInResponse;
  if (reqId && (["error", "always", "off"] as string[]).includes(reqId)) cfg.reqIdInResponse = reqId as ReqIdMode;

  if (patch.injectMissing !== undefined) {
    cfg.injectMissing = patch.injectMissing === "true" || patch.injectMissing === "1";
  }

  /* 设备指纹：每号一个还是一起共用一个 device_id。热生效，下一笔请求就按新值走 */
  const dev = patch.deviceIdMode;
  if (dev === "shared" || dev === "per-account") cfg.deviceIdMode = dev;

  /* 调度策略：改了下一笔请求就按新策略挑号，不用重启 */
  const pool = patch.poolStrategy;
  if (pool === "sticky" || pool === "balanced") cfg.poolStrategy = pool;

  /* 认证风控：开关与阈值都可以在面板里热改，下一笔请求就按新值走 */
  if (patch.authGuard !== undefined) cfg.authGuard = patch.authGuard === "true" || patch.authGuard === "1";
  if (patch.authGuardMaxFails !== undefined) {
    const n = Number(patch.authGuardMaxFails);
    if (Number.isFinite(n) && n >= 1) cfg.authGuardMaxFails = Math.min(10000, Math.floor(n));
  }
  if (patch.authGuardWindowSec !== undefined) {
    const n = Number(patch.authGuardWindowSec);
    if (Number.isFinite(n) && n >= 1) cfg.authGuardWindowSec = Math.min(86400, Math.floor(n));
  }
  if (patch.authGuardBlockSec !== undefined) {
    const n = Number(patch.authGuardBlockSec);
    if (Number.isFinite(n) && n >= 1) cfg.authGuardBlockSec = Math.min(7 * 86400, Math.floor(n));
  }
}
