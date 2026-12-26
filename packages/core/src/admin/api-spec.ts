import type { LogLocale } from "#core/types";
import { logLocale } from "#core/i18n/log";

/**
 * 面板 REST 接口清单（唯一真源）。
 *
 * 一份表同时供两处使用：
 *   - GET /api/openapi.json   给外部工具（Swagger UI / Postman / 代码生成）
 *   - 面板「API 文档」页      按分组渲染，能展开看示例请求体 / 响应体 / curl
 *
 * 为什么带示例：光有「POST /api/accounts」这一行没法用 ——
 * 得知道 body 长什么样、返回长什么样。所以每条都写 request / response 例子，
 * 渲染时和 OpenAPI 里的 example 是同一份数据，不会出现「文档一份、示例另一份」。
 */
export interface ApiDoc {
  method: "GET" | "POST" | "DELETE" | "PATCH";
  path: string;
  group: string;
  summary: Record<LogLocale, string>;
  /** 更细的说明（可选） */
  note?: Record<LogLocale, string>;
  /** 查询参数简表，如 "page? size? q?" */
  query?: string;
  /** 请求体示例（GET / DELETE 一般没有） */
  request?: unknown;
  /** 响应体示例：**完整信封**，含 code / data / msg / time / rid */
  response: unknown;
  /** true 表示不需要登录票据 */
  public?: boolean;
}

const both = (zh: string, en: string): Record<LogLocale, string> => ({ "zh-CN": zh, "en-US": en });

/** 统一信封示例：所有 /api 接口都是这个形状 */
const env = (data: unknown): unknown => ({
  code: 0,
  data,
  msg: "ok",
  time: 1796460000000,
  rid: "req_7fQ2mZ1aB9cD4eF6gH8iJ0kL"
});

const accountRow = {
  id: "acc_f409f0dc13a7",
  label: "主力号",
  kind: "oauth",
  status: "active",
  weight: 1,
  requestCount: 128,
  errorCount: 0,
  exhaustedUntil: null,
  exhaustedReason: null,
  lastError: null,
  deviceId: "9f2c…(32 字节 hex，脱敏)",
  accountUuid: "b1c2…(脱敏)",
  scope: "user:inference user:profile",
  expiresAt: 1796437249,
  hasRefreshToken: true,
  usage: {
    windows: {
      "5h": { utilization: 22, resetsAt: 1796461199 },
      "7d": { utilization: 100, resetsAt: 1796623199 }
    }
  }
};
export const API_DOCS: ApiDoc[] = [
  /* ---------------- 会话 ---------------- */
  {
    method: "GET", path: "/api/session/challenge", group: "auth", public: true,
    summary: both("登录握手：拿 CSRF token 与一次性 challenge", "Login handshake: get the CSRF token and one-time challenge"),
    note: both(
      "登录前必须先调这个。响应里的 csrf 放进 POST /session 的 X-CSRF-Token 头，challenge 放进 body.challenge。" +
      " 同时服务端下发 HttpOnly + SameSite=Strict 的 cg_login Cookie（值就是 challenge，双提交）。120 秒过期，用一次即废。",
      "Call this before logging in. Put csrf in the X-CSRF-Token header of POST /session and challenge in body.challenge." +
      " The server also sets an HttpOnly + SameSite=Strict cg_login cookie (double submit). Expires in 120s, single use."
    ),
    response: env({ csrf: "a1b2…(hex)", challenge: "…(base64url)", expiresAt: 1796503200, expiresIn: 120 })
  },
  {
    method: "POST", path: "/api/session", group: "auth", public: true,
    summary: both("登录：密钥 + CSRF + 一次性 challenge 换双票据（access 2 小时 / refresh 30 天）", "Log in: key + CSRF + one-time challenge for the ticket pair"),
    note: both(
      "必须带 X-CSRF-Token 头 + cg_login Cookie，并把 challenge 写进 body；缺一样 → 403 LOGIN_CHALLENGE（不验密钥）。" +
      " 错密钥 → 401 BAD_KEY，先等 AUTH_FAIL_DELAY_MS（默认 2s）。跨站 Origin / Sec-Fetch-Site → 403 BAD_ORIGIN。",
      "Requires the X-CSRF-Token header, the cg_login cookie and challenge in the body; missing any → 403 LOGIN_CHALLENGE." +
      " Wrong key → 401 BAD_KEY after AUTH_FAIL_DELAY_MS (2s). Cross-site Origin / Sec-Fetch-Site → 403 BAD_ORIGIN."
    ),
    request: { key: "你的登录密钥", challenge: "GET /session/challenge 拿到的 challenge" },
    response: env({ token: "p1.…(access 票据)", expiresAt: 1796503200, ttl: 7200, refreshToken: "r1.…", refreshExpiresAt: 1799095200, refreshTtl: 2592000, version: "1.27.1" })
  },
  {
    method: "GET", path: "/api/session", group: "auth",
    summary: both("当前票据是否有效（顺带滑动续期）", "Check whether the current ticket is valid (and slide-renew it)"),
    response: env({ authed: true, renewed: false, expiresAt: 1796503200, version: "1.27.1" })
  },
  {
    method: "POST", path: "/api/session/refresh", group: "auth", public: true,
    summary: both("用 refresh 换新的一组票据（refresh 一次性）", "Exchange a refresh token for a new ticket pair (single use)"),
    note: both("refresh 消费即吊销：同一张第二次用会 401 REFRESH_REPLAY。", "Refresh tokens are single-use: replaying one returns 401 REFRESH_REPLAY."),
    request: { refreshToken: "r1.…" },
    response: env({ token: "p1.…(新 access)", expiresAt: 1796506800, refreshToken: "r1.…(新)", refreshExpiresAt: 1799095200, version: "1.27.1" })
  },
  {
    method: "DELETE", path: "/api/session", group: "auth",
    summary: both("注销并作废所有已发出的票据", "Log out and revoke every issued ticket"),
    note: both("要带有效票据（没票据 401）。", "Requires a valid ticket (401 otherwise)."),
    response: env({ loggedOut: true })
  },

  /* ---------------- 系统 ---------------- */
  {
    method: "GET", path: "/api/panel/info", group: "system",
    summary: both("面板信息：版本、模板、号池计数", "Panel info: version, template, pool counters"),
    response: env({ version: "1.2.1", template: { id: "default", name: "默认控制台", version: "1.0.0", builtin: true }, pool: { active: 4, total: 7 } })
  },
  {
    method: "GET", path: "/api/overview", group: "system",
    summary: both("概览统计（号池构成、近 24 小时、今日用量）", "Overview stats"),
    response: env({ pool: { active: 4, exhausted: 1, cooling: 1, disabled: 1, total: 7 }, last24h: { requests: 60, blocked: 10, errors: 10 }, today: { requests: 0, tokens: 0 } })
  },
  {
    method: "GET", path: "/api/update", group: "system", query: "force?",
    summary: both("检查更新；force=1 跳过 6 小时缓存", "Update check; force=1 bypasses the 6h cache"),
    response: env({ ok: true, current: "1.2.1", latest: "1.2.1", tag: "v1.2.1", url: "https://github.com/MoTeam-cn/ClaudeGate/releases/tag/v1.2.1", publishedAt: "2026-12-05T09:00:00Z", notes: "## 1.2.1\n…", via: "server" })
  },
  {
    method: "POST", path: "/api/net/ipcheck", group: "system",
    summary: both("立即做一次出口自检", "Run an egress self-check now"),
    response: env({ ok: true, summary: "出口 192.168.1.9 经代理 http://192.168.1.9:7890，可达 api.anthropic.com", proxyConfigured: true, proxyIgnored: false, latencyMs: 320 })
  },

  /* ---------------- 号池 ---------------- */
  {
    method: "GET", path: "/api/accounts", group: "accounts",
    summary: both("号池列表（凭据脱敏）", "List pool accounts (credentials masked)"),
    response: env([accountRow])
  },
  {
    method: "POST", path: "/api/accounts", group: "accounts",
    summary: both("新建账号", "Create an account"),
    note: both("oauth 号给 accessToken / refreshToken；console 号给 apiKey", "OAuth accounts take accessToken / refreshToken; console keys take apiKey"),
    request: { label: "主力号", kind: "oauth", accessToken: "sk-ant-oat01-…", refreshToken: "sk-ant-ort01-…" },
    response: env(accountRow)
  },
  {
    method: "PATCH", path: "/api/accounts/:id", group: "accounts",
    summary: both("改备注 / 启用停用 / 改权重", "Rename, enable/disable, change weight"),
    request: { label: "备用号", status: "active", weight: 2 },
    response: env(accountRow)
  },
  {
    method: "DELETE", path: "/api/accounts/:id", group: "accounts",
    summary: both("删除账号", "Delete an account"),
    response: env({ ok: true })
  },
  {
    method: "GET", path: "/api/accounts/:id/usage", group: "accounts",
    summary: both("查这个号的额度窗口", "Fetch this account's quota windows"),
    response: env({ ok: true, windows: { "5h": { utilization: 22, resetsAt: 1796461199, status: "allowed" }, "7d": { utilization: 100, resetsAt: 1796623199, status: "rejected" } } })
  },
  {
    method: "GET", path: "/api/accounts/usage", group: "accounts",
    summary: both("批量查全部账号的额度", "Fetch quota for every account"),
    response: env([{ id: "acc_f409f0dc13a7", ok: true, windows: { "5h": { utilization: 22, resetsAt: 1796461199 } } }])
  },
  {
    method: "POST", path: "/api/accounts/:id/refresh", group: "accounts",
    summary: both("刷新账号信息（邮箱、套餐）", "Refresh profile (email, plan)"),
    response: env({ ok: true, updated: 1 })
  },
  {
    method: "POST", path: "/api/accounts/:id/token", group: "accounts",
    summary: both("手动刷新这个号的令牌", "Refresh this account's token manually"),
    response: env({ ok: true, expiresAt: 1796506800 })
  },
  {
    method: "POST", path: "/api/accounts/token", group: "accounts",
    summary: both("全部刷新令牌", "Refresh all tokens"),
    response: env({ refreshed: 5, failed: 1, skipped: 0 })
  },
  {
    method: "GET", path: "/api/accounts/token-state", group: "accounts",
    summary: both("令牌续期状态（下次刷新时间、失败次数）", "Token refresh state"),
    response: env({ lastRunAt: 1796459000000, nextRunAt: 1796462600000, accounts: [{ id: "acc_f409f0dc13a7", lastRefreshedAt: 1796459000, refreshNextAt: 1796462600, refreshFailCount: 0 }] })
  },
  {
    method: "POST", path: "/api/accounts/:id/revive", group: "accounts",
    summary: both("解除额度封印", "Clear the exhausted seal"),
    response: env({ ok: true, revived: 1 })
  },
  {
    method: "POST", path: "/api/accounts/:id/reset", group: "accounts",
    summary: both("重置状态（清冷却与错误计数）", "Reset status (cooldowns, error count)"),
    response: env({ ok: true })
  },
  {
    method: "POST", path: "/api/accounts/:id/device-share", group: "accounts",
    summary: both("用这个号的 device_id 作为全池共用指纹", "Adopt this account's device_id for the whole pool"),
    note: both("会同时把设备指纹模式切成 shared", "Also switches DEVICE_ID_MODE to shared"),
    response: env({ ok: true, sharedDeviceId: "9f2c…(脱敏)", mode: "shared" })
  },
  {
    method: "POST", path: "/api/accounts/batch", group: "accounts",
    summary: both("批量导入（每行一个凭据）", "Batch import, one credential per line"),
    request: { kind: "auto", text: "sk-ant-oat01-aaa,refresh-aaa\nsk-ant-oat01-bbb,refresh-bbb" },
    response: env({ created: 2, failed: 0, errors: [] })
  },
  {
    method: "GET", path: "/api/accounts/export", group: "accounts",
    summary: both("导出账号（含凭据明文，慎用）", "Export accounts (plaintext credentials)"),
    note: both("明文导出，只在回环或 HTTPS 下允许", "Plaintext export; only allowed on loopback or HTTPS"),
    response: env([{ id: "acc_f409f0dc13a7", label: "主力号", accessToken: "sk-ant-oat01-…", refreshToken: "sk-ant-ort01-…" }])
  },

  /* ---------------- OAuth ---------------- */
  {
    method: "POST", path: "/api/oauth/start", group: "oauth",
    summary: both("开始订阅号授权，拿授权链接与 state", "Start OAuth, returns the authorize URL and state"),
    response: env({ url: "https://claude.ai/oauth/authorize?code=true&client_id=…&state=…", state: "6a1f2c3d" })
  },
  {
    method: "POST", path: "/api/oauth/finish", group: "oauth",
    summary: both("提交授权回调，落地账号", "Finish OAuth and create the account"),
    note: both("url 可以直接粘贴整条回调链接，网关自己抽 code 与 state", "You can paste the whole callback URL; the gateway extracts code and state"),
    request: { state: "6a1f2c3d", url: "http://localhost:54545/callback?code=abc123&state=6a1f2c3d" },
    response: env(accountRow)
  },
  {
    method: "POST", path: "/api/oauth/relogin/start", group: "oauth",
    summary: both("对已有账号重新授权", "Re-authorize an existing account"),
    request: { id: "acc_f409f0dc13a7" },
    response: env({ url: "https://claude.ai/oauth/authorize?…", state: "9b2e4f1a" })
  },
  {
    method: "POST", path: "/api/oauth/relogin/finish", group: "oauth",
    summary: both("完成重新授权", "Finish re-authorization"),
    request: { state: "9b2e4f1a", url: "http://localhost:54545/callback?code=xyz789&state=9b2e4f1a" },
    response: env(accountRow)
  },

  /* ---------------- API Key ---------------- */
  {
    method: "GET", path: "/api/keys", group: "keys",
    summary: both("Key 列表（含今日用量与配额）", "List API keys with today's usage"),
    response: env([{ id: "key_1a2b3c", name: "cli", keyPrefix: "sk-cg-1a2b…", enabled: true, quota: 0, today: { requests: 0, tokens: 0 }, allowedModels: [], boundAccountId: null, createdAt: 1796000000 }])
  },
  {
    method: "POST", path: "/api/keys", group: "keys",
    summary: both("新建 Key；明文只回一次", "Create a key; plaintext is returned once"),
    request: { name: "cli", quota: 0, allowedModels: [], boundAccountId: null },
    response: env({ id: "key_1a2b3c", name: "cli", key: "sk-cg-明文只在这一次响应里出现", today: { requests: 0, tokens: 0 } })
  },
  {
    method: "PATCH", path: "/api/keys/:id", group: "keys",
    summary: both("改 Key 配置", "Update a key"),
    request: { name: "cli-2", quota: 1000000, allowedModels: ["claude-opus-5-5"], boundAccountId: null },
    response: env({ id: "key_1a2b3c", name: "cli-2", quota: 1000000 })
  },
  {
    method: "POST", path: "/api/keys/:id/reset", group: "keys",
    summary: both("换密钥（旧值立刻失效）", "Rotate the key secret"),
    response: env({ id: "key_1a2b3c", key: "sk-cg-新的明文，只出现这一次" })
  },
  {
    method: "DELETE", path: "/api/keys/:id", group: "keys",
    summary: both("删除 Key", "Delete a key"),
    response: env({ ok: true })
  },

  /* ---------------- 日志 ---------------- */
  {
    method: "GET", path: "/api/logs/requests", group: "logs", query: "page? size? key? status? q?",
    summary: both("请求日志（分页 + 过滤）", "Request logs (paged, filterable)"),
    response: env({ total: 60, page: 1, size: 20, rows: [{ id: 1, ts: 1796450000000, keyName: "cli", accountLabel: "主力号", model: "claude-opus-5-5", status: 200, outcome: "ok", durationMs: 1820, inputTokens: 1200, outputTokens: 340, reqId: "req_…" }] })
  },
  {
    method: "GET", path: "/api/logs/runtime", group: "logs", query: "page? size? level? q?",
    summary: both("运行日志（分页 + 级别过滤）", "Runtime logs (paged, level filter)"),
    response: env({ total: 26, page: 1, size: 50, rows: [{ id: 9, ts: 1796450000000, level: "info", msg: "面板：模板已切换为 my-console" }] })
  },
  {
    method: "POST", path: "/api/logs/prune", group: "logs",
    summary: both("按天/条数清理日志", "Prune logs by age or row count"),
    request: { days: 14, maxRows: 20000 },
    response: env({ days: 14, maxRows: 20000 })
  },

  /* ---------------- 设置 / 模型 ---------------- */
  {
    method: "GET", path: "/api/settings", group: "settings",
    summary: both("读设置（守卫、指纹、调度、日志保留）", "Read settings"),
    response: env({ guardMode: "strict", stegoMode: "block", reqIdInResponse: "error", injectMissing: false, deviceIdMode: "shared", sharedDeviceId: "9f2c…(脱敏)", poolStrategy: "sticky", logRetentionDays: 14, runtimeLogMax: 20000 })
  },
  {
    method: "POST", path: "/api/settings", group: "settings",
    summary: both("写设置（热生效的项下一笔请求就生效）", "Write settings (hot-reloaded where applicable)"),
    request: { guardMode: "strict", deviceIdMode: "shared", poolStrategy: "balanced", logRetentionDays: 14 },
    response: env({ guardMode: "strict", deviceIdMode: "shared", poolStrategy: "balanced", logRetentionDays: "14" })
  },
  {
    method: "GET", path: "/api/models", group: "models",
    summary: both("模型目录状态", "Model catalog status"),
    response: env({ source: "upstream", count: 12, error: null })
  },
  {
    method: "POST", path: "/api/models/refresh", group: "models",
    summary: both("重新拉模型目录", "Reload the model catalog"),
    response: env({ source: "upstream", count: 12, error: null })
  },
  {
    method: "GET", path: "/api/models/limits", group: "models",
    summary: both("读模型上下文限制与隐藏清单", "Read model context limits and hidden list"),
    response: env({ limits: { "claude-opus-5-5": 256000, "deepseek-v4.1-flash": 200000 }, hidden: ["claude-haiku-4-5"] })
  },
  {
    method: "POST", path: "/api/models/limits", group: "models",
    summary: both("写模型上下文限制", "Write model context limits"),
    request: { limits: { "claude-opus-5-5": 256000, "deepseek-v4.1-flash": 200000 } },
    response: env({ ok: true, count: 2 })
  },
  {
    method: "POST", path: "/api/models/disable", group: "models",
    summary: both("写隐藏模型清单", "Write the hidden-model list"),
    request: { ids: ["claude-haiku-4-5"] },
    response: env({ ok: true, hidden: 1, exposed: 11 })
  },
  {
    method: "GET", path: "/api/admin/key", group: "settings",
    summary: both("登录密钥状态（只有指纹，没有明文）", "Login key status (fingerprint only)"),
    response: env({ keyFile: "/data/admin.json", envFile: "/data/.env", envMirrored: true, masterFingerprint: "sha256:ab12…" })
  },
  {
    method: "POST", path: "/api/admin/key/reset", group: "settings",
    summary: both("重置登录密钥；明文只回一次", "Reset the login key; plaintext returned once"),
    request: { key: "自定义密钥，可省略" },
    response: env({ key: "新的登录密钥，只出现这一次", info: { keyFile: "/data/admin.json", masterFingerprint: "sha256:cd34…" } })
  },

  /* ---------------- 模板 ---------------- */
  {
    method: "GET", path: "/api/templates", group: "templates",
    summary: both("模板列表（含 valid / invalidReason / 多语言表）", "List templates"),
    response: env({ active: "default", userDir: "/data/templates", templates: [{ id: "default", name: "默认控制台", version: "1.0.0", description: "Vue 3 + naive-ui…", nameI18n: { "zh-CN": "默认控制台", "en-US": "Default console" }, descriptionI18n: { "zh-CN": "…", "en-US": "…" }, author: "MoTeam-cn", builtin: true, active: true, enabled: true, valid: true, invalidReason: "" }] })
  },
  {
    method: "POST", path: "/api/templates/:id/activate", group: "templates",
    summary: both("切换到某个模板", "Activate a template"),
    note: both("地址不变，前端需要整页刷新才会换成另一套产物", "The URL does not change; the page needs a full reload to pick up the other build"),
    response: env({ active: "my-console" })
  },
  {
    method: "POST", path: "/api/templates/:id/enabled", group: "templates",
    summary: both("启用 / 停用", "Enable or disable"),
    request: { enabled: false },
    response: env({ active: "default", templates: [] })
  },
  {
    method: "DELETE", path: "/api/templates/:id", group: "templates",
    summary: both("注销（删目录）", "Unregister (deletes the directory)"),
    response: env({ ok: true })
  },
  {
    method: "GET", path: "/api/templates/:id/manifest", group: "templates",
    summary: both("读某个模板的 manifest.json", "Read a template's manifest.json"),
    response: env({ id: "my-console", version: "1.0.0", name: { "zh-CN": "我的控制台", "en-US": "My console" }, description: { "zh-CN": "一句话", "en-US": "One line" } })
  },

  /* ---------------- 文件（只读） ---------------- */
  {
    method: "GET", path: "/api/files/roots", group: "files",
    summary: both("可用根目录（data / docs）", "Available roots (data / docs)"),
    response: env([{ id: "data", label: "数据", dir: "/data", available: true }, { id: "docs", label: "文档", dir: "/app/docs", available: true }])
  },
  {
    method: "GET", path: "/api/files", group: "files", query: "root, path?",
    summary: both("列目录", "List a directory"),
    response: env({ root: "docs", path: "", entries: [{ name: "templates.md", path: "templates.md", dir: false, size: 4780, mtime: 1796459000 }] })
  },
  {
    method: "GET", path: "/api/files/read", group: "files", query: "root, path",
    summary: both("读文件（文本 ≤512KB / 图片 ≤4MB）", "Read a file (text <=512KB, images <=4MB)"),
    response: env({ root: "docs", path: "templates.md", name: "templates.md", kind: "text", size: 4780, text: "# 模板（控制台前端）…" })
  },

  /* ---------------- 数据库（默认只读） ---------------- */
  {
    method: "GET", path: "/api/db/schema", group: "db",
    summary: both("表与视图清单 + 行数", "Tables/views with row counts"),
    response: env({ tables: [{ name: "accounts", rows: 7 }, { name: "request_logs", rows: 60 }] })
  },
  {
    method: "POST", path: "/api/db/query", group: "db",
    summary: both("跑一条 SQL（默认脱敏、写操作要显式开启）", "Run one SQL statement (masked by default)"),
    request: { sql: "SELECT id, label, status FROM accounts LIMIT 5" },
    response: env({ columns: ["id", "label", "status"], rows: [{ id: "acc_f409f0dc13a7", label: "主力号", status: "active" }], truncated: false, masked: true, ms: 3 })
  }
];

const GROUP_NAMES: Record<string, Record<LogLocale, string>> = {
  auth: both("会话与鉴权", "Session & auth"),
  system: both("系统", "System"),
  accounts: both("号池", "Accounts"),
  oauth: both("OAuth 授权", "OAuth"),
  keys: both("API Key", "API keys"),
  logs: both("日志", "Logs"),
  settings: both("设置与管理员密钥", "Settings & admin key"),
  models: both("模型目录", "Models"),
  templates: both("模板", "Templates"),
  files: both("文件（只读）", "Files (read-only)"),
  db: both("数据库", "Database")
};

/** 分组顺序：按「写模板的人大概会先看什么」排 */
export const API_GROUP_ORDER = ["auth", "system", "accounts", "oauth", "keys", "logs", "settings", "models", "templates", "files", "db"];

export function groupName(group: string, locale: LogLocale): string {
  return GROUP_NAMES[group]?.[locale] ?? group;
}

/**
 * 生成 OpenAPI 3.1 文档。
 *
 * 每条都带 example：requestBody 用 request，200 响应用 response（完整信封）。
 * 这样 Swagger UI / Postman 里点开就有示例可抄，不用猜字段。
 */
export function openApiDocument(serverUrl?: string, apiBase = "/api"): Record<string, unknown> {
  const locale = logLocale();
  const paths: Record<string, Record<string, unknown>> = {};

  for (const d of API_DOCS) {
    /* API_DOCS 里的 path 还是 /api/… 的写法；对外展示时换成控制台 API 的真实前缀
       （<PANEL_PATH>/api）—— 面板路径改了，文档里的地址也跟着变 */
    const p = apiBase + d.path.replace(/^\/api/, "");
    const item = (paths[p] ??= {});
    const params: unknown[] = [];
    for (const m of p.matchAll(/:([A-Za-z0-9_]+)/g)) {
      params.push({ name: m[1], in: "path", required: true, schema: { type: "string" } });
    }
    if (d.query) {
      for (const q of d.query.split(/[,\s]+/).filter(Boolean)) {
        const name = q.replace(/\?$/, "");
        params.push({ name, in: "query", required: false, schema: { type: "string" } });
      }
    }

    item[d.method.toLowerCase()] = {
      summary: d.summary[locale],
      /* description 只放补充说明；别再塞另一种语言的 summary，那是噪声 */
      description: d.note?.[locale] ?? "",
      tags: [d.group],
      parameters: params,
      ...(d.public ? { security: [] } : {}),
      ...(d.request !== undefined
        ? { requestBody: { required: true, content: { "application/json": { schema: { type: "object" }, example: d.request } } } }
        : {}),
      responses: {
        "200": {
          description: "统一信封 { code, data, msg, time, rid }",
          content: { "application/json": { schema: { type: "object" }, example: d.response } }
        }
      }
    };
  }

  return {
    openapi: "3.1.0",
    info: {
      title: "ClaudeGate 面板接口",
      version: "1.0.0",
      description:
        "面板 REST，挂在 <PANEL_PATH>/api/ 下（面板是 /x9k2m/，API 就是 /x9k2m/api/…）。" +
        " 除 /api/hello 与登录握手（<PANEL_PATH>/api/session/challenge）外，全部要求 Authorization: Bearer <票据>（access 2 小时，可静默续期）。" +
        " 响应统一为 { code, data, msg, time, rid }。"
    },
    ...(serverUrl ? { servers: [{ url: serverUrl }] } : {}),
    "x-groups": API_GROUP_ORDER.map((id) => ({ id, name: GROUP_NAMES[id] ?? { "zh-CN": id, "en-US": id } })),
    components: { securitySchemes: { panel: { type: "http", scheme: "bearer" } } },
    security: [{ panel: [] }],
    paths
  };
}
