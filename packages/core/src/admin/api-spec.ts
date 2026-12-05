import type { LogLocale } from "#core/types";
import { logLocale } from "#core/i18n/log";

/**
 * 面板 REST 接口清单。
 *
 * 存在的理由：模板是可以由别人写的（见 docs/templates.md），
 * 写模板的人需要知道有哪些接口、怎么鉴权、参数长什么样 —— 光靠读代码不算文档。
 *
 * 一份表同时供两处使用：
 *   - GET /api/openapi.json   给外部工具（Swagger UI / Postman / 代码生成）
 *   - 面板「API 文档」页      按分组列出来，带中英摘要
 */
export interface ApiDoc {
  method: "GET" | "POST" | "DELETE" | "PATCH";
  path: string;
  group: string;
  summary: Record<LogLocale, string>;
  /** 查询参数简表；没有就不写 */
  query?: string;
  /** 请求体字段简表 */
  body?: string;
}

const both = (zh: string, en: string): Record<LogLocale, string> => ({ "zh-CN": zh, "en-US": en });

export const API_GROUPS: Array<Record<LogLocale, string>> = [];

export const API_DOCS: ApiDoc[] = [
  /* ---- 会话 ---- */
  { method: "POST", path: "/api/session", group: "auth", summary: both("用登录密钥换临时票据（12 小时）", "Exchange the login key for a 12h ticket"), body: "{ key }" },
  { method: "POST", path: "/api/session/renew", group: "auth", summary: both("续期票据（带 x-cg-renew-token）", "Renew the ticket (x-cg-renew-token)") },
  { method: "DELETE", path: "/api/session", group: "auth", summary: both("注销当前票据", "Drop the current ticket") },

  /* ---- 概览 / 系统 ---- */
  { method: "GET", path: "/api/panel/info", group: "system", summary: both("面板信息：版本、模板、号池计数", "Panel info: version, template, pool counters") },
  { method: "GET", path: "/api/overview", group: "system", summary: both("概览统计（号池构成、近 24 小时、今日用量）", "Overview stats") },
  { method: "GET", path: "/api/update", group: "system", summary: both("检查更新；force=1 跳过 6 小时缓存", "Update check; force=1 bypasses the 6h cache"), query: "force?" },
  { method: "POST", path: "/api/net/ipcheck", group: "system", summary: both("立即做一次出口自检", "Run an egress self-check now") },

  /* ---- 账号 ---- */
  { method: "GET", path: "/api/accounts", group: "accounts", summary: both("号池列表（凭据脱敏）", "List pool accounts (credentials masked)") },
  { method: "POST", path: "/api/accounts", group: "accounts", summary: both("新建账号", "Create an account"), body: "{ label, kind, accessToken | apiKey }" },
  { method: "PATCH", path: "/api/accounts/:id", group: "accounts", summary: both("改备注 / 启用停用 / 改权重", "Rename, enable/disable, change weight"), body: "{ label?, status?, weight? }" },
  { method: "DELETE", path: "/api/accounts/:id", group: "accounts", summary: both("删除账号", "Delete an account") },
  { method: "GET", path: "/api/accounts/:id/usage", group: "accounts", summary: both("查这个号的额度窗口", "Fetch this account's quota windows") },
  { method: "GET", path: "/api/accounts/usage", group: "accounts", summary: both("批量查全部账号的额度", "Fetch quota for every account") },
  { method: "POST", path: "/api/accounts/:id/refresh", group: "accounts", summary: both("刷新账号信息（邮箱、套餐）", "Refresh profile (email, plan)") },
  { method: "POST", path: "/api/accounts/:id/token", group: "accounts", summary: both("手动刷新这个号的令牌", "Refresh this account's token manually") },
  { method: "POST", path: "/api/accounts/token", group: "accounts", summary: both("全部刷新令牌", "Refresh all tokens") },
  { method: "GET", path: "/api/accounts/token-state", group: "accounts", summary: both("令牌续期状态（下次刷新时间、失败次数）", "Token refresh state") },
  { method: "POST", path: "/api/accounts/:id/revive", group: "accounts", summary: both("解除额度封印", "Clear the exhausted seal") },
  { method: "POST", path: "/api/accounts/:id/reset", group: "accounts", summary: both("重置状态（清冷却与错误计数）", "Reset status (cooldowns, error count)") },
  { method: "POST", path: "/api/accounts/:id/device-share", group: "accounts", summary: both("用这个号的 device_id 作为全池共用指纹", "Adopt this account's device_id for the whole pool") },
  { method: "POST", path: "/api/accounts/batch", group: "accounts", summary: both("批量导入（每行一个凭据）", "Batch import"), body: "{ text, kind? }" },
  { method: "GET", path: "/api/accounts/export", group: "accounts", summary: both("导出账号（含凭据明文，慎用）", "Export accounts (plaintext credentials)") },

  /* ---- OAuth ---- */
  { method: "POST", path: "/api/oauth/start", group: "oauth", summary: both("开始订阅号授权", "Start an OAuth flow") },
  { method: "POST", path: "/api/oauth/finish", group: "oauth", summary: both("提交授权回调，落地账号", "Finish OAuth and create the account"), body: "{ state, code | url }" },
  { method: "POST", path: "/api/oauth/relogin/start", group: "oauth", summary: both("对已有账号重新授权", "Re-authorize an existing account"), body: "{ id }" },
  { method: "POST", path: "/api/oauth/relogin/finish", group: "oauth", summary: both("完成重新授权", "Finish re-authorization"), body: "{ state, code | url }" },

  /* ---- API Key ---- */
  { method: "GET", path: "/api/keys", group: "keys", summary: both("Key 列表（含今日用量与配额）", "List API keys") },
  { method: "POST", path: "/api/keys", group: "keys", summary: both("新建 Key；明文只回一次", "Create a key; plaintext returned once"), body: "{ name, quota?, allowedModels?, boundAccountId? }" },
  { method: "PATCH", path: "/api/keys/:id", group: "keys", summary: both("改 Key 配置", "Update a key"), body: "{ name?, quota?, allowedModels?, boundAccountId? }" },
  { method: "POST", path: "/api/keys/:id/reset", group: "keys", summary: both("换密钥（旧值立刻失效）", "Rotate the key secret") },
  { method: "DELETE", path: "/api/keys/:id", group: "keys", summary: both("删除 Key", "Delete a key") },

  /* ---- 日志 ---- */
  { method: "GET", path: "/api/logs/requests", group: "logs", summary: both("请求日志（分页 + 过滤）", "Request logs"), query: "page? size? key? status? q?" },
  { method: "GET", path: "/api/logs/runtime", group: "logs", summary: both("运行日志（分页 + 级别过滤）", "Runtime logs"), query: "page? size? level? q?" },
  { method: "POST", path: "/api/logs/prune", group: "logs", summary: both("按天/条数清理日志", "Prune logs"), body: "{ days?, maxRows? }" },

  /* ---- 设置 / 模型 ---- */
  { method: "GET", path: "/api/settings", group: "settings", summary: both("读设置（守卫、指纹、调度、日志保留）", "Read settings") },
  { method: "POST", path: "/api/settings", group: "settings", summary: both("写设置（热生效的项下一笔请求就生效）", "Write settings"), body: "{ guardMode?, stegoMode?, reqIdInResponse?, injectMissing?, deviceIdMode?, poolStrategy?, logRetentionDays?, runtimeLogMax? }" },
  { method: "GET", path: "/api/models", group: "models", summary: both("模型目录状态", "Model catalog status") },
  { method: "POST", path: "/api/models/refresh", group: "models", summary: both("重新拉模型目录", "Reload the model catalog") },
  { method: "GET", path: "/api/models/limits", group: "models", summary: both("读模型上下文限制与隐藏清单", "Read model context limits and hidden list") },
  { method: "POST", path: "/api/models/limits", group: "models", summary: both("写模型上下文限制", "Write model context limits"), body: "{ limits }" },
  { method: "POST", path: "/api/models/disable", group: "models", summary: both("写隐藏模型清单", "Write the hidden-model list"), body: "{ ids }" },
  { method: "GET", path: "/api/admin/key", group: "settings", summary: both("登录密钥状态（只有指纹，没有明文）", "Login key status (fingerprint only)") },
  { method: "POST", path: "/api/admin/key/reset", group: "settings", summary: both("重置登录密钥；明文只回一次", "Reset the login key"), body: "{ key? }" },

  /* ---- 模板 ---- */
  { method: "GET", path: "/api/templates", group: "templates", summary: both("模板列表（含 valid / invalidReason / 多语言表）", "List templates") },
  { method: "POST", path: "/api/templates/:id/activate", group: "templates", summary: both("切换到某个模板", "Activate a template") },
  { method: "POST", path: "/api/templates/:id/enabled", group: "templates", summary: both("启用 / 停用", "Enable or disable"), body: "{ enabled }" },
  { method: "DELETE", path: "/api/templates/:id", group: "templates", summary: both("注销（删目录）", "Unregister (deletes the directory)") },
  { method: "GET", path: "/api/templates/:id/manifest", group: "templates", summary: both("读某个模板的 manifest.json", "Read a template's manifest.json") },

  /* ---- 文件（只读） ---- */
  { method: "GET", path: "/api/files/roots", group: "files", summary: both("可用根目录（data / docs）", "Available roots") },
  { method: "GET", path: "/api/files", group: "files", summary: both("列目录", "List a directory"), query: "root, path?" },
  { method: "GET", path: "/api/files/read", group: "files", summary: both("读文件（文本 ≤512KB / 图片 ≤4MB）", "Read a file"), query: "root, path" },

  /* ---- 数据库（默认只读） ---- */
  { method: "GET", path: "/api/db/schema", group: "db", summary: both("表与视图清单 + 行数", "Tables/views with row counts") },
  { method: "POST", path: "/api/db/query", group: "db", summary: both("跑一条 SQL（默认脱敏、写操作要显式开启）", "Run one SQL statement"), body: "{ sql }" }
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
 * 只描述「有什么接口、怎么鉴权、参数是什么」，不追求把响应 schema 写全 ——
 * 响应体本身用统一信封 { code, data, msg, time, rid }（见 docs/panel.md）。
 */
export function openApiDocument(serverUrl?: string): Record<string, unknown> {
  const locale = logLocale();
  const paths: Record<string, Record<string, unknown>> = {};

  for (const d of API_DOCS) {
    const key = d.path;
    const item = (paths[key] ??= {});
    const params: unknown[] = [];
    for (const m of d.path.matchAll(/:([A-Za-z0-9_]+)/g)) {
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
      description: d.summary[locale === "zh-CN" ? "en-US" : "zh-CN"],
      tags: [d.group],
      parameters: params,
      ...(d.body ? { requestBody: { content: { "application/json": { schema: { type: "object", description: d.body } } } } } : {}),
      responses: { "200": { description: "统一信封 { code, data, msg, time, rid }" } }
    };
  }

  return {
    openapi: "3.1.0",
    info: {
      title: "ClaudeGate 面板接口",
      version: "1.0.0",
      description:
        "面板 REST。除 /api/hello 与 /api/session 外，全部要求 Authorization: Bearer <票据>（12 小时，可续期）。" +
        " 响应统一为 { code, data, msg, time, rid }。"
    },
    ...(serverUrl ? { servers: [{ url: serverUrl }] } : {}),
    /* 分组的中英名与顺序 —— 面板按它渲染，省得前端再维护一份 */
    "x-groups": API_GROUP_ORDER.map((id) => ({
      id,
      name: GROUP_NAMES[id] ?? { "zh-CN": id, "en-US": id }
    })),
    components: {
      securitySchemes: { panel: { type: "http", scheme: "bearer" } }
    },
    security: [{ panel: [] }],
    paths
  };
}
