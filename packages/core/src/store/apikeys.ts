import crypto from "node:crypto";
import { bind } from "#core/store/db";
import { dbTable } from "#core/store/orm/index";
import type { Database } from "#core/store/db";
import { randHex } from "#core/utils";
import type { ApiKeyInput, ApiKeyRecord, ApiKeyUsage, FingerprintMode } from "#core/types";

const KEY_PREFIX = "sk-gw-";
const KEY_BODY_BYTES = 24;

interface Row extends Record<string, unknown> {
  id: string;
  name: string;
  key_hash: string;
  key_prefix: string;
  enabled: number;
  fingerprint_mode: string;
  allowed_models: string;
  allowed_protocols: string;
  quota_enabled: number;
  rate_limit_per_min: number;
  daily_request_limit: number;
  daily_token_limit: number;
  bound_account_id: string | null;
  created_at: number;
  updated_at: number;
}

function splitList(v: string): string[] {
  return String(v || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function joinList(v: string[] | undefined): string {
  return (v ?? []).map((s) => String(s).trim()).filter(Boolean).join(",");
}

function toRecord(r: Row): ApiKeyRecord {
  return {
    id: r.id,
    name: r.name,
    keyHash: r.key_hash,
    keyPrefix: r.key_prefix,
    enabled: r.enabled === 1,
    fingerprintMode: (r.fingerprint_mode === "passthrough" ? "passthrough" : "claude_code") as FingerprintMode,
    allowedModels: splitList(r.allowed_models),
    allowedProtocols: splitList(r.allowed_protocols),
    quotaEnabled: r.quota_enabled === 1,
    rateLimitPerMin: r.rate_limit_per_min,
    dailyRequestLimit: r.daily_request_limit,
    dailyTokenLimit: r.daily_token_limit,
    boundAccountId: r.bound_account_id,
    createdAt: r.created_at,
    updatedAt: r.updated_at
  };
}

export function hashApiKey(plaintext: string): string {
  return crypto.createHash("sha256").update(plaintext).digest("hex");
}

export function newApiKeyPlaintext(): string {
  return KEY_PREFIX + crypto.randomBytes(KEY_BODY_BYTES).toString("base64url");
}

export function apiKeyPrefix(plaintext: string): string {
  if (plaintext.length <= 18) return plaintext;
  return plaintext.slice(0, 14) + "..." + plaintext.slice(-4);
}

export function isApiKeyPlaintext(v: string): boolean {
  return typeof v === "string" && v.startsWith(KEY_PREFIX);
}

export interface ApiKeyStore {
  list(): ApiKeyRecord[];
  get(id: string): ApiKeyRecord | null;
  create(input: ApiKeyInput): { record: ApiKeyRecord; plaintext: string };
  /** 换一把新密钥，其余配置（名字、额度、绑定、指纹策略）原样保留 */
  resetSecret(id: string): { record: ApiKeyRecord; plaintext: string } | null;
  importKey(input: ApiKeyInput, plaintext: string): ApiKeyRecord;
  update(id: string, patch: Partial<ApiKeyInput> & { enabled?: boolean }): ApiKeyRecord | null;
  remove(id: string): boolean;
  findByPlaintext(plaintext: string): ApiKeyRecord | null;
  usage(keyId: string, day: string): ApiKeyUsage;
  bumpUsage(keyId: string, day: string, delta: { requests?: number; promptTokens?: number; completionTokens?: number }): void;
  usageDays(keyId: string, days: number): ApiKeyUsage[];
  todayTotals(day: string): { requests: number; tokens: number };
}

function dayString(ts = Date.now()): string {
  return new Date(ts).toISOString().slice(0, 10);
}

interface UsageRow extends Record<string, unknown> {
  key_id: string;
  day: string;
  requests: number;
  prompt_tokens: number;
  completion_tokens: number;
  cache_tokens: number;
}

export function createApiKeyStore(db: Database): ApiKeyStore {
  const raw = db.raw;
  /*
   * api_keys 走 ORM；api_key_usage 只有两处需要手写 SQL ——
   * 一个是 ON CONFLICT 累加（必须原子），一个是 GROUP BY 汇总。
   */
  const keys = dbTable<Row>(db, "api_keys");
  const usageT = dbTable<UsageRow>(db, "api_key_usage");

  function get(id: string): ApiKeyRecord | null {
    const row = keys.where({ id }).first();
    return row ? toRecord(row) : null;
  }

  function list(): ApiKeyRecord[] {
    return keys.orderBy("created_at").find().map(toRecord);
  }

  function insert(input: ApiKeyInput, plaintext: string): ApiKeyRecord {
    const now = Math.floor(Date.now() / 1000);
    const id = "key_" + randHex(8);
    keys.insert({
      id,
      name: input.name,
      key_hash: hashApiKey(plaintext),
      key_prefix: apiKeyPrefix(plaintext),
      enabled: 1,
      fingerprint_mode: input.fingerprintMode ?? "claude_code",
      allowed_models: joinList(input.allowedModels),
      allowed_protocols: joinList(input.allowedProtocols),
      quota_enabled: input.quotaEnabled ? 1 : 0,
      rate_limit_per_min: input.rateLimitPerMin ?? 0,
      daily_request_limit: input.dailyRequestLimit ?? 0,
      daily_token_limit: input.dailyTokenLimit ?? 0,
      bound_account_id: input.boundAccountId ?? null,
      created_at: now,
      updated_at: now
    } as unknown as Partial<Row>);
    const created = get(id);
    if (!created) throw new Error("api key insert failed");
    return created;
  }

  function create(input: ApiKeyInput): { record: ApiKeyRecord; plaintext: string } {
    const plaintext = newApiKeyPlaintext();
    return { record: insert(input, plaintext), plaintext };
  }

  function importKey(input: ApiKeyInput, plaintext: string): ApiKeyRecord {
    return insert(input, plaintext);
  }

  /**
   * 重置密钥。只换 key_hash / key_prefix，其它字段一律不动 ——
   * 用户想换一把密钥时不该被迫重建整个 Key（那样额度、绑定、指纹策略全丢）。
   */
  function resetSecret(id: string): { record: ApiKeyRecord; plaintext: string } | null {
    const cur = get(id);
    if (!cur) return null;
    const plaintext = newApiKeyPlaintext();
    keys.where({ id }).update({
      key_hash: hashApiKey(plaintext),
      key_prefix: apiKeyPrefix(plaintext),
      updated_at: Math.floor(Date.now() / 1000)
    });
    const record = get(id);
    return record ? { record, plaintext } : null;
  }

  function update(id: string, patch: Partial<ApiKeyInput> & { enabled?: boolean }): ApiKeyRecord | null {
    const cur = get(id);
    if (!cur) return null;
    const now = Math.floor(Date.now() / 1000);
    keys.where({ id }).update({
      name: patch.name ?? cur.name,
      enabled: (patch.enabled !== undefined ? patch.enabled : cur.enabled) ? 1 : 0,
      fingerprint_mode: patch.fingerprintMode ?? cur.fingerprintMode,
      allowed_models: patch.allowedModels !== undefined ? joinList(patch.allowedModels) : cur.allowedModels.join(","),
      allowed_protocols: patch.allowedProtocols !== undefined ? joinList(patch.allowedProtocols) : cur.allowedProtocols.join(","),
      quota_enabled: (patch.quotaEnabled !== undefined ? patch.quotaEnabled : cur.quotaEnabled) ? 1 : 0,
      rate_limit_per_min: patch.rateLimitPerMin !== undefined ? patch.rateLimitPerMin : cur.rateLimitPerMin,
      daily_request_limit: patch.dailyRequestLimit !== undefined ? patch.dailyRequestLimit : cur.dailyRequestLimit,
      daily_token_limit: patch.dailyTokenLimit !== undefined ? patch.dailyTokenLimit : cur.dailyTokenLimit,
      bound_account_id: patch.boundAccountId !== undefined ? patch.boundAccountId : cur.boundAccountId,
      updated_at: now
    } as unknown as Partial<Row>);
    return get(id);
  }

  function remove(id: string): boolean {
    usageT.where({ key_id: id }).remove();
    return keys.where({ id }).remove() > 0;
  }

  function findByPlaintext(plaintext: string): ApiKeyRecord | null {
    const hash = hashApiKey(plaintext);
    const row = keys.where({ key_hash: hash }).first();
    return row ? toRecord(row) : null;
  }

  function usage(keyId: string, day: string): ApiKeyUsage {
    const row = usageT.where({ key_id: keyId, day }).first();
    if (!row) return { keyId, day, requests: 0, promptTokens: 0, completionTokens: 0, cacheTokens: 0 };
    return {
      keyId: row.key_id,
      day: row.day,
      requests: row.requests,
      promptTokens: row.prompt_tokens,
      completionTokens: row.completion_tokens,
      cacheTokens: row.cache_tokens
    };
  }

  function bumpUsage(
    keyId: string,
    day: string,
    delta: { requests?: number; promptTokens?: number; completionTokens?: number; cacheTokens?: number }
  ): void {
    /*
     * 计数累加必须走 upsert 的 add 分支（生成 x = x + excluded.x）。
     * 先读后写会在并发请求下丢数 —— 网关每个请求都会调这里。
     */
    usageT.upsert(
      {
        key_id: keyId,
        day,
        requests: delta.requests ?? 0,
        prompt_tokens: delta.promptTokens ?? 0,
        completion_tokens: delta.completionTokens ?? 0,
        cache_tokens: delta.cacheTokens ?? 0
      },
      {
        onConflict: ["key_id", "day"],
        add: ["requests", "prompt_tokens", "completion_tokens", "cache_tokens"]
      }
    );
  }

  function usageDays(keyId: string, days: number): ApiKeyUsage[] {
    const rows = usageT.where({ key_id: keyId }).orderBy("day", "desc").limit(days).find() as unknown as Array<{
      key_id: string;
      day: string;
      requests: number;
      prompt_tokens: number;
      completion_tokens: number;
      cache_tokens: number;
    }>;
    return rows.map((r) => ({
      keyId: r.key_id,
      day: r.day,
      requests: r.requests,
      promptTokens: r.prompt_tokens,
      completionTokens: r.completion_tokens,
      cacheTokens: r.cache_tokens
    }));
  }

  function todayTotals(day: string): { requests: number; tokens: number } {
    const sums = usageT.where({ day }).sums({ r: ["requests"], t: ["prompt_tokens", "completion_tokens", "cache_tokens"] });
    return { requests: sums.r ?? 0, tokens: sums.t ?? 0 };
  }

  return {
    list,
    get,
    create,
    resetSecret,
    importKey,
    update,
    remove,
    findByPlaintext,
    usage,
    bumpUsage,
    usageDays,
    todayTotals
  };
}

export { dayString };
