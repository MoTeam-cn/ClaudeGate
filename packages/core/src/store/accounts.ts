import { dbTable } from "#core/store/orm/index";
import type { Database } from "#core/store/db";
import { randHex } from "#core/utils";
import { newDeviceId } from "#core/userid";
import { pickVersion } from "#core/fingerprint/attribution";
import type {
  Account,
  AccountInput,
  AccountKind,
  AccountStatus,
  RateLimitObservation,
  UsageSnapshot
} from "#core/types";
import { toAccount } from "#core/store/accounts/schema";
import type { Row } from "#core/store/accounts/schema";
import { createAccountOps } from "#core/store/accounts/ops";
export * from "#core/store/accounts/schema";

export interface AccountStore {
  list(): Account[];
  get(id: string): Account | null;
  create(input: AccountInput): Account;
  update(id: string, patch: Partial<AccountInput> & { status?: AccountStatus }): Account | null;
  remove(id: string): boolean;
  setStatus(id: string, status: AccountStatus, lastError?: string | null): void;
  markOk(id: string): void;
  markError(id: string, message: string, cooldownMs: number): void;
  bumpRequest(id: string): void;
  clearCooldowns(): void;
  countByStatus(): Record<string, number>;
  /** 额度耗尽：标记为 exhausted 并记下恢复时刻 */
  markExhausted(
    id: string,
    reason: string,
    untilSec: number,
    detail?: { code: string; params?: Record<string, string | number> }
  ): void;
  /** 把到期的 exhausted 账号放回 active，返回放回的数量 */
  reviveDue(nowSec: number): number;
  /** 手动解除耗尽 */
  clearExhausted(id: string): void;
  /** 取号专属 device_id；没有就生成并落库 */
  ensureDeviceId(id: string): string;
  /** 号池里已经存在的某个 device_id（建号最早的那个），没有则 null */
  firstDeviceId(): string | null;
  /**
   * 取这个号钉住的 Claude Code 版本号，**单调递增**：客户端报得更高就更新，
   * 报得更低则保持原值（真机自动更新不会回退）。
   * seen 为 null（客户端没带 UA）时只读不写。返回空串表示这个号还没有版本号。
   */
  ensureCcVersion(id: string, seen: string | null): string;
  /** 保存用量快照 */
  saveUsage(id: string, usage: UsageSnapshot): void;
  /** 保存从响应头观察到的限流状态 */
  saveRateLimit(id: string, rl: RateLimitObservation): void;
}

export function createAccountStore(db: Database): AccountStore {
  const raw = db.raw;
  const table = dbTable<Row>(db, "accounts");

  function get(id: string): Account | null {
    const row = table.where({ id }).first();
    return row ? toAccount(row) : null;
  }

  function list(): Account[] {
    return table.orderBy("created_at").find().map(toAccount);
  }

  function create(input: AccountInput): Account {
    const now = Math.floor(Date.now() / 1000);
    const id = "acc_" + randHex(8);
    table.insert({
      id,
      label: input.label,
      kind: input.kind,
      access_token: input.accessToken ?? null,
      refresh_token: input.refreshToken ?? null,
      api_key: input.apiKey ?? null,
      expires_at: input.expiresAt ?? null,
      last_refresh_at: input.lastRefreshedAt ?? null,
      scope: input.scope ?? null,
      client_id: input.clientId ?? null,
      mode: input.mode ?? null,
      account_uuid: input.accountUuid ?? null,
      email: input.email ?? null,
      status: "active",
      last_error: null,
      error_count: 0,
      request_count: 0,
      weight: input.weight ?? 1,
      cooldown_until: null,
      created_at: now,
      updated_at: now
    } as unknown as Partial<Row>);
    const created = get(id);
    if (!created) throw new Error("account insert failed");
    return created;
  }

  function update(id: string, patch: Partial<AccountInput> & { status?: AccountStatus }): Account | null {
    const cur = get(id);
    if (!cur) return null;
    const now = Math.floor(Date.now() / 1000);
    const next = {
      label: patch.label ?? cur.label,
      kind: patch.kind ?? cur.kind,
      accessToken: patch.accessToken !== undefined ? patch.accessToken : cur.accessToken,
      refreshToken: patch.refreshToken !== undefined ? patch.refreshToken : cur.refreshToken,
      apiKey: patch.apiKey !== undefined ? patch.apiKey : cur.apiKey,
      expiresAt: patch.expiresAt !== undefined ? patch.expiresAt : cur.expiresAt,
      lastRefreshedAt: patch.lastRefreshedAt !== undefined ? patch.lastRefreshedAt : (cur.lastRefreshedAt ?? null),
      plan: patch.plan !== undefined ? patch.plan : (cur.plan ?? null),
      planAt: patch.planAt !== undefined ? patch.planAt : (cur.planAt ?? null),
      scope: patch.scope !== undefined ? patch.scope : cur.scope,
      clientId: patch.clientId !== undefined ? patch.clientId : cur.clientId,
      mode: patch.mode !== undefined ? patch.mode : cur.mode,
      accountUuid: patch.accountUuid !== undefined ? patch.accountUuid : cur.accountUuid,
      email: patch.email !== undefined ? patch.email : cur.email,
      weight: patch.weight !== undefined ? patch.weight : cur.weight,
      status: patch.status ?? cur.status
    };
    table.where({ id }).update({
      label: next.label,
      kind: next.kind,
      access_token: next.accessToken,
      refresh_token: next.refreshToken,
      api_key: next.apiKey,
      expires_at: next.expiresAt,
      last_refresh_at: next.lastRefreshedAt,
      plan: next.plan,
      plan_at: next.planAt,
      scope: next.scope,
      client_id: next.clientId,
      mode: next.mode,
      account_uuid: next.accountUuid,
      email: next.email,
      weight: next.weight,
      status: next.status,
      updated_at: now
    } as unknown as Partial<Row>);
    return get(id);
  }

  function remove(id: string): boolean {
    return table.where({ id }).remove() > 0;
  }

  /* 状态与生命周期整体搬到 accounts/ops.ts 了 */
  const ops = createAccountOps(db);
  const {
    setStatus, markOk, markError, bumpRequest, clearCooldowns, countByStatus,
    markExhausted, reviveDue, clearExhausted, ensureDeviceId, firstDeviceId, ensureCcVersion,
    saveUsage, saveRateLimit
  } = ops;

  return { list, get, create, update, remove, ...ops };
}
