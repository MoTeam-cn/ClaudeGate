import type { TableModel } from "#core/store/schema/types";

/**
 * 数据表模型 —— 整个系统**唯一**描述表结构的地方。
 *
 * 加字段就在对应表里加一行，启动时自动 ALTER；不要再去别处写 CREATE TABLE。
 * 破坏性变更（改名、删列、改约束）走 BROKEN_MIGRATIONS。
 */
export const SCHEMA_VERSION = 1;

export const MODELS: TableModel[] = [
  {
    name: "accounts",
    columns: {
      id: { type: "text", pk: true },
      label: { type: "text", notNull: true },
      kind: { type: "text", notNull: true },
      access_token: { type: "text" },
      refresh_token: { type: "text" },
      api_key: { type: "text" },
      expires_at: { type: "integer" },
      /* 上次成功换票的时刻（秒）。refresh_token 长期不用会被上游判过期，
         所以除了「access_token 快到期」之外，还要有一条「太久没换过票」的保活规则 */
      last_refresh_at: { type: "integer" },
      /* 档位（pro / max / ultra…）来自 OAuth 档案接口；以前只从用量接口拿，
         而用量接口经常不返回 subscription_type，于是面板上一直是 null */
      plan: { type: "text" },
      plan_at: { type: "integer" },
      scope: { type: "text" },
      client_id: { type: "text" },
      mode: { type: "text" },
      account_uuid: { type: "text" },
      /** 这个号钉住的设备指纹（仅账号级 device 模式用） */
      device_id: { type: "text" },
      /** 这个号钉住的 Claude Code 版本号，单调递增（只升不降） */
      cc_version: { type: "text" },
      email: { type: "text" },
      status: { type: "text", notNull: true, default: "'active'" },
      last_error: { type: "text" },
      error_count: { type: "integer", notNull: true, default: 0 },
      request_count: { type: "integer", notNull: true, default: 0 },
      weight: { type: "integer", notNull: true, default: 1 },
      cooldown_until: { type: "integer" },
      exhausted_until: { type: "integer" },
      exhausted_reason: { type: "text" },
      /* 结构的封禁原因：code 由前端翻译，reason 只作兜底与日志 */
      exhausted_code: { type: "text" },
      exhausted_params: { type: "text" },
      usage_json: { type: "text" },
      usage_at: { type: "integer" },
      rate_limit_json: { type: "text" },
      created_at: { type: "integer", notNull: true },
      updated_at: { type: "integer", notNull: true }
    },
    indexes: [
      { name: "idx_accounts_status", columns: ["status"] },
      { name: "idx_accounts_kind", columns: ["kind"] }
    ]
  },
  {
    name: "api_keys",
    columns: {
      id: { type: "text", pk: true },
      name: { type: "text", notNull: true },
      key_hash: { type: "text", notNull: true, unique: true },
      key_prefix: { type: "text", notNull: true },
      enabled: { type: "integer", notNull: true, default: 1 },
      fingerprint_mode: { type: "text", notNull: true, default: "'claude_code'" },
      allowed_models: { type: "text", notNull: true, default: "''" },
      allowed_protocols: { type: "text", notNull: true, default: "''" },
      quota_enabled: { type: "integer", notNull: true, default: 0 },
      rate_limit_per_min: { type: "integer", notNull: true, default: 0 },
      daily_request_limit: { type: "integer", notNull: true, default: 0 },
      daily_token_limit: { type: "integer", notNull: true, default: 0 },
      bound_account_id: { type: "text" },
      created_at: { type: "integer", notNull: true },
      updated_at: { type: "integer", notNull: true }
    }
  },
  {
    name: "api_key_usage",
    columns: {
      key_id: { type: "text", notNull: true },
      day: { type: "text", notNull: true },
      requests: { type: "integer", notNull: true, default: 0 },
      prompt_tokens: { type: "integer", notNull: true, default: 0 },
      completion_tokens: { type: "integer", notNull: true, default: 0 },
      cache_tokens: { type: "integer", notNull: true, default: 0 }
    },
    pk: ["key_id", "day"]
  },
  {
    name: "request_logs",
    columns: {
      id: { type: "text", pk: true },
      ts: { type: "integer", notNull: true },
      client_ip: { type: "text" },
      api_key_id: { type: "text" },
      api_key_name: { type: "text" },
      protocol: { type: "text" },
      method: { type: "text" },
      path: { type: "text" },
      model: { type: "text" },
      upstream_model: { type: "text" },
      account_id: { type: "text" },
      account_label: { type: "text" },
      status: { type: "integer" },
      outcome: { type: "text", notNull: true },
      block_reason: { type: "text" },
      block_detail: { type: "text" },
      duration_ms: { type: "integer" },
      stream: { type: "integer", notNull: true, default: 0 },
      prompt_tokens: { type: "integer", notNull: true, default: 0 },
      completion_tokens: { type: "integer", notNull: true, default: 0 },
      cache_creation_tokens: { type: "integer", notNull: true, default: 0 },
      cache_read_tokens: { type: "integer", notNull: true, default: 0 },
      error_message: { type: "text" },
      user_agent: { type: "text" },
      upstream_request_id: { type: "text" },
      rate_limit_snapshot: { type: "text" }
    },
    indexes: [
      { name: "idx_request_logs_ts", columns: ["ts"] },
      { name: "idx_request_logs_outcome", columns: ["outcome"] },
      { name: "idx_request_logs_key", columns: ["api_key_id"] },
      { name: "idx_request_logs_account", columns: ["account_id"] },
      { name: "idx_request_logs_account_ts", columns: ["account_id", "ts"] }
    ]
  },
  {
    name: "runtime_logs",
    columns: {
      id: { type: "integer", pk: true, autoincrement: true },
      ts: { type: "integer", notNull: true },
      level: { type: "text", notNull: true },
      scope: { type: "text" },
      message: { type: "text", notNull: true },
      detail: { type: "text" }
    },
    indexes: [{ name: "idx_runtime_logs_ts", columns: ["ts"] }]
  },
  {
    name: "alert_channels",
    columns: {
      id: { type: "text", pk: true },
      kind: { type: "text", notNull: true },
      url: { type: "text" },
      headers: { type: "text" },
      template: { type: "text" },
      enabled: { type: "integer", notNull: true, default: 1 },
      created_at: { type: "integer", notNull: true }
    }
  },
  {
    name: "alert_rules",
    columns: {
      id: { type: "text", pk: true },
      kind: { type: "text", notNull: true },
      enabled: { type: "integer", notNull: true, default: 1 },
      threshold: { type: "real", notNull: true, default: 0 },
      window_sec: { type: "integer", notNull: true, default: 600 },
      cooldown_sec: { type: "integer", notNull: true, default: 1800 },
      channel_id: { type: "text" },
      created_at: { type: "integer", notNull: true }
    }
  },
  {
    name: "alert_events",
    columns: {
      id: { type: "text", pk: true },
      rule_id: { type: "text", notNull: true },
      kind: { type: "text", notNull: true },
      fired_at: { type: "integer", notNull: true },
      resolved_at: { type: "integer" },
      payload: { type: "text" },
      notified: { type: "integer", notNull: true, default: 0 },
      notify_error: { type: "text" }
    },
    indexes: [
      { name: "idx_alert_events_fired", columns: ["fired_at"] },
      { name: "idx_alert_events_rule", columns: ["rule_id", "resolved_at"] }
    ]
  },
  {
    name: "usage_samples",
    columns: {
      account_id: { type: "text", notNull: true },
      ts: { type: "integer", notNull: true },
      window: { type: "text", notNull: true },
      utilization: { type: "real" },
      resets_at: { type: "integer" }
    },
    indexes: [{ name: "idx_usage_samples", columns: ["account_id", "ts"] }]
  },
  {
    name: "settings",
    columns: {
      key: { type: "text", pk: true },
      value: { type: "text", notNull: true },
      updated_at: { type: "integer", notNull: true, default: 0 }
    }
  }
];

/**
 * 破坏性变更的逃生舱。
 *
 * 声明式迁移只做「加表、加列、加索引」——这三件事永远安全。改名、删列、
 * 改约束这类操作没法从「模型 vs 现状」推出来（谁是源谁是要删的？），
 * 所以必须显式写脚本、编个号，按顺序执行一次。
 *
 * 写的时候记住三件事：
 *  1. 每条语句都要能重复执行不出错（用 IF NOT EXISTS / 先查再改）
 *  2. 涉及数据搬迁要先建新表、拷数据、再删旧表
 *  3. 编号只增不减，已发布的编号永远不要改
 */
export const BROKEN_MIGRATIONS: Array<{ version: number; sql: string[] }> = [
  /* 示例（不要删掉这段注释，它比文档容易看到）：
     {
       version: 2,
       sql: [
         "ALTER TABLE accounts ADD COLUMN temp_label TEXT",
         "UPDATE accounts SET temp_label = label",
         "ALTER TABLE accounts DROP COLUMN label",
         "ALTER TABLE accounts RENAME COLUMN temp_label TO label"
       ]
     }
  */
];
