import type { Agent as HttpsAgent } from "node:https";
import type { Agent as HttpAgent } from "node:http";
import type { ProxySpec } from "#core/net/proxy";
import type { UserIdMode } from "#core/userid";

/** 请求头守卫模式 */
export type GuardMode = "strict" | "lenient" | "off";
/** 隐写拦截模式 */
export type StegoMode = "block" | "strip" | "log" | "off";
/** 请求 ID 回显模式 */
export type ReqIdMode = "error" | "always" | "off";
/**
 * device_id 的分配方式。
 *
 * - `per-account`：每个号一个（默认）。上游看到的是「一个号一台设备」
 * - `shared`：全池共用一个。上游看到的是「同一台设备登了多个号」
 *
 * 怎么选看出口：出口 IP 只有一个、号也就几个时，共用更像「一台机器多个账号」，
 * 比「一个 IP 后面冒出三台设备」自然；反过来号多、出口 IP 也多时，按号分配更能隔开风险。
 */
export type DeviceIdMode = "per-account" | "shared";

/**
 * 号池调度策略。
 *
 * - sticky：一个会话认准一个号，只要这个号还能用就一直用它（默认）。
 *   好处是同一个会话的指纹/会话 id 不会跳号，最贴近真实客户端。
 *   代价是一个人的长会话只会烧一个号的额度，另一个号一直闲着。
 * - balanced：会话仍然有粘性，但**最多占用一个号 poolStickySec 秒**，
 *   到点之后下一笔请求换到下一个号（按 weight 轮询）。
 *   池子里几个号就会轮流用到，代价是长会话会换号。
 */
export type PoolStrategy = "sticky" | "balanced";

/** 后端日志语言 */
export type LogLocale = "zh-CN" | "en-US";
export type OAuthMode = "claude_ai" | "console" | "design";
export type LogLevel = "debug" | "info" | "warn" | "error";

/** 单个模型的上下文窗口与最大输出 */
export interface ModelLimit {
  /** 上下文窗口（token） */
  context: number;
  /** 最大输出（token）；null 表示不限制 */
  maxOutput: number | null;
}

export interface Config {
  port: number;
  host: string;
  publicUrl: string;
  /** 上游 429/5xx 时最多换几个号重试（含第一次，所以 1 = 不重试） */
  upstreamRetries: number;
  /** 注入 Claude Code 的归因头（system 第一段）。关掉只用于对照排查 */
  attributionHeader: boolean;
  /** cc_entrypoint 的值，默认 cli */
  attributionEntrypoint: string;
  /**
   * 每个模型的上下文窗口与最大输出。键是归一化后的模型名（小写、去 [1m]、去日期后缀），
   * "*" 是兜底项。见 src/model-limits.ts 的语法说明。
   */
  modelLimits: Record<string, ModelLimit>;
  /** 上下文超限怎么处理：block 拒绝（默认）/ log 只记 / off 不查 */
  contextGuard: "block" | "log" | "off";
  /** 超限容差。0.1 = 允许超出 10% 才拒绝 —— 客户端计数和真实计数不会完全一致 */
  contextHeadroom: number;
  /** 请求体身份校验：block 拒绝（默认）/ log 只记 / off 不查 */
  identityMode: "block" | "log" | "off";
  /**
   * 单张图片的 token 上限。官方是按模型给的（Haiku 4.5 是 1568，
   * Opus 5.5 / Sonnet 5.5 是 4784），网关拿不到这条通道，用一个可配的默认值。
   */
  imageMaxTokens: number;
  dataDir: string;
  secret: string;

  /**
   * 控制台挂载路径，默认 /panel。
   * 改成别的（比如 /x9k2m）能让扫路径的脚本猜不到入口 —— 只是提高门槛，
   * 真正的防线仍然是登录密钥。
   */
  panelPath: string;
  /** 访问 / 是否 302 到面板路径。默认关：跳转等于把入口位置告诉扫描器 */
  panelRootRedirect: boolean;

  /** 价目表候选地址（依次尝试）；空 = 用内置候选 */
  pricingUrls: string[];
  /** 运行时拉取间隔（秒）；0 = 只用镜像内置表 */
  pricingRefreshSec: number;
  /** 拉取失败是否直接报错（默认 false：静默回退到旧价） */
  pricingStrict: boolean;

  /** 告警总开关 */
  alertEnabled: boolean;
  /** 一个默认 webhook 通道（配了就在启动时自动建） */
  alertWebhookUrl: string;
  /** 全局冷却（秒） */
  alertCooldownSec: number;

  /** 自动备份（默认开） */
  backupEnabled: boolean;
  /** 每天几点备份（0-23，本地时间） */
  backupHour: number;
  /** 保留份数 */
  backupKeep: number;
  /** SQLite 的同步级别：full 保证提交即落盘，normal 更快但断电可能丢最近几次提交 */
  sqliteSync: "normal" | "full";

  upstreamBase: string;
  upstreamProxy: string;
  /** 上游通道：auto / https / fetch */
  transport: "auto" | "https" | "fetch";
  /** metadata.user_id 的重写模式 */
  rewriteUserId: UserIdMode;
  /** device_id 怎么分配：按号一个 / 全池共用 */
  deviceIdMode: DeviceIdMode;
  /**
   * 派生会话的**静默窗口**（秒）：一个会话只要还在请求就一直沿用，
   * 彻底静默超过这个时长之后，下一笔才开新会话。0 表示永不轮换。
   */
  sessionIdTtlSec: number;
  /** 后端日志语言：zh-CN（默认）/ en-US。面板的日志页也跟着它 */
  logLocale: LogLocale;
  /** 号池调度：sticky（一个会话认准一个号）/ balanced（按窗口轮流） */
  poolStrategy: PoolStrategy;
  /** balanced 模式下，同一会话最多占用一个号的时长（秒） */
  poolStickySec: number;
  /** 面板「数据库」页是否允许写操作（默认只读） */
  panelDbWrite: boolean;
  /** 面板查询单次最多回多少行 */
  panelDbRowLimit: number;
  /** 面板「文件」页的文档根目录 */
  docsDir: string;
  tlsMin: string;
  /** 出站 TLS 密码套件；空串表示用 Node 默认 */
  tlsCiphers: string;
  tlsMax: string;
  upstreamAlpn: string;
  upstreamTimeoutMs: number;
  upstreamMaxSockets: number;

  maxBodyBytes: number;
  shutdownGraceMs: number;

  guardMode: GuardMode;
  guardRequire: string[];
  injectMissing: boolean;
  /** 请求头规范集合的施加方式，见 fingerprint/canonical.ts */
  headerMode: "union" | "canonical" | "off";

  stegoMode: StegoMode;
  reqIdInResponse: ReqIdMode;

  /** access_token 后台巡检开关。关掉就只剩请求路径上的兜底 */
  tokenAutoRefresh: boolean;
  /** 巡检间隔（秒），最小 15 */
  tokenRefreshIntervalSec: number;
  /** 剩余有效期不足这么多秒就提前刷，最小 60 */
  tokenRefreshLeadSec: number;

  /** 额度后台轮询开关。开着的意义：面板没开时列表里的额度也是新的 */
  usageAutoRefresh: boolean;
  /** 额度轮询间隔（秒），最小 60，默认 900 */
  usageRefreshIntervalSec: number;

  /** 面板 API 请求签名：off 关闭 / warn 只记日志 / on 强制 */
  signMode: "off" | "warn" | "on";

  /** 认证失败风控：同 IP 窗口内失败达阈值就封禁；关掉退回「永远 401」的旧行为 */
  authGuard: boolean;
  /** 窗口内允许的认证失败次数 */
  authGuardMaxFails: number;
  /** 认证失败计数的滑动窗口（秒） */
  authGuardWindowSec: number;
  /** 首次封禁时长（秒）；同一 IP 再犯翻倍 */
  authGuardBlockSec: number;
  /** 封禁时长上限（秒） */
  authGuardMaxBlockSec: number;
  /** 全站窗口内失败总数阈值；<=0 关闭全站熔断 */
  authGuardGlobalFails: number;
  authGuardGlobalWindowSec: number;
  authGuardGlobalBlockSec: number;

  trustProxy: boolean;
  adminToken: string;
  /** 主密钥；首次启动自动生成并镜像进 .env */
  adminSecret: string;
  /** .env 路径；空串表示不读也不镜像 */
  envFile: string;
  tokenTtlDays: number;

  oauthMode: OAuthMode;
  oauthClientId: string;
  oauthScopes: string[];
  oauthAuthorizeUrl: string;
  oauthTokenUrl: string;
  oauthManualRedirect: string;
  oauthRolesUrl: string;
  /** GET /api/oauth/profile，用来拿真名字 */
  oauthProfileUrl: string;
  /** 出口自检用的 IP 回显服务 */
  ipCheckUrl: string;
  /** Claude Code 的模型目录地址 */
  modelCatalogUrl: string;
  /** 目录缓存多久算过期（毫秒） */
  modelCatalogTtlMs: number;
  /** 消息接口的模型校验：strict 不在目录里就报错 / off 放行 */
  modelValidation: "strict" | "off";
  /** 部署级隐藏清单（MODEL_DISABLED），跟面板里勾掉的取并集 */
  modelDisabled: string[];
  /** 出口自检模式：off / warn / block */
  ipCheckMode: "off" | "warn" | "block";
  apiKeyUrl: string;

  defaultModel: string;
  maxTokensDefault: number;
  logLevel: LogLevel;

  /** 内部：到上游的 keep-alive Agent（https 目标） */
  agent?: HttpsAgent;
  /** 内部：到上游的 keep-alive Agent（http 目标，测试与内网用） */
  agentHttp?: HttpAgent;
  /** 内部：解析好的出站代理；null 表示直连 */
  proxy?: ProxySpec | null;
}
