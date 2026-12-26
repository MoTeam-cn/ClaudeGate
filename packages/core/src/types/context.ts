import type { Config, ReqIdMode } from "#core/types/config";
import type { ApiKeyRecord } from "#core/types/keys";
import type { Database } from "#core/store/db";
import type { AccountStore } from "#core/store/accounts";
import type { ApiKeyStore } from "#core/store/apikeys";
import type { LogStore } from "#core/store/logs";
import type { Pricing } from "#core/pricing/index";
import type { AlertEngine } from "#core/alerts/engine";
import type { BackupLoop } from "#core/backup/index";
import type { EgressGuard } from "#core/net/egress-guard";
import type { SettingsStore } from "#core/store/settings";
import type { Scheduler } from "#core/pool/scheduler";
import type { CredentialManager } from "#core/pool/credentials";
import type { TokenRefreshLoop } from "#core/pool/refresh-loop";
import type { UsageLoop } from "#core/pool/usage-loop";
import type { Metrics } from "#core/store/metrics";
import type { QuotaGuard } from "#core/middleware/quota";
import type { ModelCatalogHandle } from "#core/model-catalog";
import type { AuthGuard } from "#core/security/auth-guard";

export type Protocol = "anthropic" | "openai" | "admin" | "other";
export type CredentialKind = "oauth" | "apikey";

/** 每请求上下文：请求 ID、来源、协议，供响应与日志共用 */
export interface RequestMeta {
  id: string;
  startedAt: number;
  clientIp: string;
  protocol: Protocol;
  method: string;
  path: string;
  reqIdInResponse: ReqIdMode;
}

export interface Credential {
  kind: CredentialKind;
  access_token?: string;
  refresh_token?: string | null;
  api_key?: string;
  expires_at?: number;
  scope?: string;
  client_id?: string;
  mode?: string;
  created_at?: string;
  account?: unknown;
}

export interface PendingAuth {
  codeVerifier: string;
  redirectUri: string;
  createdAt: number;
  mode: "auto" | "manual";
  /** 重新授权时指向要覆盖的账号；添加新号时为 undefined */
  accountId?: string;
}

export interface GatewayTokenPayload {
  sub: string;
  iat: number;
  exp: number;
}

export interface AuthState {
  ok: boolean;
  reason?: string;
  /** 展示用令牌（网关令牌或 API Key 明文） */
  token?: string;
  payload?: GatewayTokenPayload;
  /** 直接把上游 sk-ant-* 透传 */
  passthroughKey?: string;
  /** 命中的数据库 API Key */
  apiKey?: ApiKeyRecord;
  /** 是否启用 Claude Code 指纹守卫（与 apiKey.fingerprintMode 联动） */
  useClaudeFingerprint?: boolean;
}

export interface Logger {
  readonly level: string;
  debug(msg: string, extra?: unknown): void;
  info(msg: string, extra?: unknown): void;
  warn(msg: string, extra?: unknown): void;
  error(msg: string, extra?: unknown): void;
}

export interface Store {
  readonly credential: Credential | null;
  saveCredential(cred: Credential): void;
  clearCredential(): void;
  putPending(state: string, value: PendingAuth): void;
  takePending(state: string): PendingAuth | undefined;
  refreshInFlight: Promise<Credential | null> | null;
}

/** 面板管理员密钥的句柄。结构写在这里，免得 types 反向依赖 admin-key */
export interface AdminKeyHandle {
  info(): {
    mode: "derived" | "custom" | "env";
    envOverride: boolean;
    createdAt: number;
    rotatedAt: number;
    masterFingerprint: string;
    keyFile: string;
    envFile: string;
    envMirrored: boolean;
  };
  verify(presented: string): boolean;
  reset(custom?: string): string;
  readonly announce: string | null;
}

export interface GatewayContext {
  cfg: Config;
  adminKey: AdminKeyHandle;
  log: Logger;
  store: Store;
  db: Database;
  accounts: AccountStore;
  keys: ApiKeyStore;
  logs: LogStore;
  settings: SettingsStore;
  scheduler: Scheduler;
  credentials: CredentialManager;
  /** access_token 的后台巡检；请求路径上的 credentials.ensure 只是兜底 */
  tokenRefresh: TokenRefreshLoop;
  /** 额度后台轮询 */
  usageLoop: UsageLoop;
  /** 内存请求桶：概览 RPM/TPM 曲线与请求链路 */
  metrics: Metrics;
  /** 认证失败风控：失败限速（只作用于鉴权失败的请求，有效 key 永远放行） */
  authGuard: AuthGuard;
  quota: QuotaGuard;
  modelCatalog: ModelCatalogHandle;
  /** 价目表与计费（三层合成：override / cached / compiled） */
  pricing: Pricing;
  /** 告警规则引擎 */
  alerts: AlertEngine;
  /** 自动备份 */
  backup: BackupLoop;
  /** 出口守卫（IP_CHECK 关时是 null） */
  egress: EgressGuard | null;
}
