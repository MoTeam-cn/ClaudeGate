export type AccountKind = "oauth" | "apikey";
/**
 * 账号状态。
 *
 * disabled 与 suspended 的区别是**要不要继续维护凭据**：
 *   disabled  禁用：彻底不管 —— 不调度、不换票、不查额度（一般用于封号/不用了）
 *   suspended 停用：只是暂时不参与调度，access_token 照换、额度照查
 *               （重新启用时是新鲜票，不会「一启用就坏」）
 */
export type AccountStatus = "active" | "disabled" | "suspended" | "error" | "exhausted";
export type FingerprintMode = "claude_code" | "passthrough";
export type Outcome = "ok" | "blocked" | "error";

/** 单个限流窗口（5 小时 / 7 天 / 按模型周窗） */
export interface UsageWindow {
  utilization: number | null;
  resetsAt: number | null;
  status?: string;
  /** limits[] 里带 scope 的行，服务端给的展示标签（模型名或界面名） */
  scopeLabel?: string;
  /** 服务端挑出来的「头条」行 —— 单值指示器显示的就是它 */
  isActive?: boolean;
}

export interface UsageSnapshot {
  /** 上游原始响应（截断）。面板上能看，省得「窗口在但没数字」时只能猜 */
  raw?: string;
  ok: boolean;
  /** oauth = 查了 /api/oauth/usage；headers = 从响应头推断；none = 没数据 */
  source: "oauth" | "headers" | "none";
  subscriptionType?: string | null;
  rateLimitsAvailable?: boolean;
  windows: Record<string, UsageWindow>;
  extraUsage?: Record<string, unknown> | null;
  error?: string | null;
  fetchedAt: number;
}

export interface RateLimitObservation {
  unifiedStatus: string | null;
  fiveHourReset: number | null;
  sevenDayReset: number | null;
  /** 响应头里直接给的百分比（0-100）。有了它就不必再打用量接口 ——
   *  官方客户端就是这么读的，sgproxy 也走这条路。 */
  fiveHourUtilization: number | null;
  sevenDayUtilization: number | null;
  overageDisabledReason: string | null;
  /**
   * 上游用这个头指名「当前真正约束住请求的是哪个窗口」：
   * anthropic-ratelimit-unified-representative-claim（取值如 five_hour / seven_day）。
   * 429 的响应头经常不带利用率，这时候它是唯一能确定窗口的线索。
   */
  representativeClaim: string | null;
  /** 每个窗口自己的状态（allowed / rejected），比 unified-status 精确 */
  fiveHourStatus: string | null;
  sevenDayStatus: string | null;
  dimensions: Record<string, { limit: number | null; remaining: number | null; reset: number | null; status?: string | null }>;
}

export interface Account {
  id: string;
  label: string;
  kind: AccountKind;
  accessToken: string | null;
  refreshToken: string | null;
  apiKey: string | null;
  expiresAt: number | null;
  /** 上次成功换票的时刻（秒）；null 表示从建号起就没刷过 */
  lastRefreshedAt?: number | null;
  /** 档位（pro / max / ultra…），来自 OAuth 档案接口 */
  plan?: string | null;
  /** 档位是什么时候拿到的 */
  planAt?: number | null;
  scope: string | null;
  clientId: string | null;
  mode: string | null;
  accountUuid: string | null;
  /** 这个号专属的 device_id，首次用到时生成，之后固定不变 */
  deviceId: string | null;
  /** 这个号钉住的 Claude Code 版本号，单调递增（只升不降） */
  ccVersion: string | null;
  email: string | null;
  status: AccountStatus;
  lastError: string | null;
  errorCount: number;
  requestCount: number;
  weight: number;
  cooldownUntil: number | null;
  /** 额度耗尽的恢复时刻（unix 秒）；到期自动回到 active */
  exhaustedUntil: number | null;
  /** 为什么被标记为耗尽，给人看的 */
  exhaustedReason: string | null;
  /** 结构的封禁原因码（前端翻译用）；老数据只有 reason 没有 code */
  exhaustedCode?: string | null;
  /** code 的占位参数，JSON 字符串 */
  exhaustedParams?: string | null;
  /** 最近一次用量快照 */
  usage: UsageSnapshot | null;
  usageAt: number | null;
  /** 最近一次从上游响应头观察到的限流状态 */
  rateLimit: RateLimitObservation | null;
  createdAt: number;
  updatedAt: number;
}

export interface AccountInput {
  label: string;
  kind: AccountKind;
  accessToken?: string | null;
  refreshToken?: string | null;
  apiKey?: string | null;
  expiresAt?: number | null;
  /** 上次成功换票的时刻（秒）—— 换票成功后由 credentials 写入 */
  lastRefreshedAt?: number | null;
  /** 档位（pro / max / ultra…）—— 档案接口拿到后写入 */
  plan?: string | null;
  planAt?: number | null;
  scope?: string | null;
  clientId?: string | null;
  mode?: string | null;
  accountUuid?: string | null;
  email?: string | null;
  weight?: number;
}
