import { dbTable, gt, inList, isNull, lte } from "#core/store/orm/index";
import { bind } from "#core/store/db";
import type { Database } from "#core/store/db";
import { newDeviceId } from "#core/userid";
import { pickVersion } from "#core/fingerprint/attribution";
import type { AccountStatus, RateLimitObservation, UsageSnapshot } from "#core/types";

/**
 * 账号的状态与生命周期操作。
 *
 * 这些原本是 createAccountStore 里的闭包，靠外层的 raw 打库。
 * 搬出来时在 createAccountOps 里重新定义 raw = db.raw，
 * 所以每个函数的函数体一字未改。
 */
/** accounts 表里本模块用到的列（其余列由 store/accounts.ts 管） */
interface Row extends Record<string, unknown> {
  id: string;
  status: string;
  last_error: string | null;
  error_count: number;
  request_count: number;
  cooldown_until: number | null;
  exhausted_until: number | null;
  exhausted_reason: string | null;
  device_id: string | null;
  cc_version: string | null;
  usage_json: string | null;
  rate_limit_json: string | null;
  updated_at: number;
}

export function createAccountOps(db: Database) {
  const raw = db.raw;
  /*
   * 日常的单行改动走 ORM：列名写错立刻抛，改字段不用同步 SQL 里的列清单。
   * 只剩两处留着手写 SQL —— countByStatus 是 GROUP BY，reviveDue 是
   * 「status = exhausted 且 (until 为空或已过期)」的批量条件更新，
   * 这两类硬塞进 DSL 只会更难读。
   */
  const acc = dbTable<Row>(db, "accounts");
  const nowSec = (): number => Math.floor(Date.now() / 1000);

  function setStatus(id: string, status: AccountStatus, lastError?: string | null): void {
    acc.where({ id }).update({ status, last_error: lastError ?? null, updated_at: nowSec() });
  }

  function markOk(id: string): void {
    acc.where({ id }).update({ error_count: 0, last_error: null, cooldown_until: null, updated_at: nowSec() });
  }

  function markError(id: string, message: string, cooldownMs: number): void {
    const now = Math.floor(Date.now() / 1000);
    const cooldownUntil = cooldownMs > 0 ? now + Math.floor(cooldownMs / 1000) : null;
    acc.where({ id }).update({ last_error: message.slice(0, 500), cooldown_until: cooldownUntil, updated_at: now });
    /* 计数必须原子自增：读-改-写会在并发下丢数 */
    acc.where({ id }).increment({ error_count: 1 });
  }

  function bumpRequest(id: string): void {
    acc.where({ id }).update({ updated_at: nowSec() });
    acc.where({ id }).increment({ request_count: 1 });
  }

  function clearCooldowns(): void {
    acc.all().update({ cooldown_until: null });
  }

  function countByStatus(): Record<string, number> {
    const rows = raw.prepare("SELECT status, COUNT(*) AS n FROM accounts GROUP BY status").all() as unknown as Array<{
      status: string;
      n: number;
    }>;
    const out: Record<string, number> = {};
    for (const r of rows) out[r.status] = r.n;
    return out;
  }

  function markExhausted(
    id: string,
    reason: string,
    untilSec: number,
    detail?: { code: string; params?: Record<string, string | number> }
  ): void {
    const now = Math.floor(Date.now() / 1000);
    acc.where({ id }).update({
      status: "exhausted",
      exhausted_until: untilSec,
      exhausted_reason: reason.slice(0, 300),
      exhausted_code: detail?.code ?? null,
      exhausted_params: detail?.params ? JSON.stringify(detail.params) : null,
      last_error: reason.slice(0, 500),
      cooldown_until: null,
      updated_at: now
    });
  }

  function reviveDue(nowSec: number): number {
    const r = raw
      .prepare(
        "UPDATE accounts SET status = 'active', exhausted_until = NULL, exhausted_reason = NULL, error_count = 0, last_error = NULL, updated_at = ? " +
          "WHERE status = 'exhausted' AND (exhausted_until IS NULL OR exhausted_until <= ?)"
      )
      .run(...bind([Math.floor(Date.now() / 1000), nowSec]));
    return Number(r.changes);
  }

  /** 取这个号的 device_id；没有就生成一个并落库，之后固定不变 */
  function ensureDeviceId(id: string): string {
    const row = raw.prepare("SELECT device_id FROM accounts WHERE id = ?").get(...bind([id])) as
      | { device_id: string | null }
      | undefined;
    if (row?.device_id) return row.device_id;
    const fresh = newDeviceId();
    acc.where({ id }).update({ device_id: fresh, updated_at: nowSec() });
    return fresh;
  }

  /**
   * 号池里已经存在的某个 device_id（按建号时间最早的算）。
   *
   * 用途：从「按号分配」切到「全池共用」时**沿用某个号已经在用的指纹**，
   * 而不是凭空生成一个新的 —— 否则所有号同时换设备，上游看到的是「这批号集体换了机器」，
   * 比一开始就统一更可疑。想指定用哪个号，走 account.shareDevice。
   */
  function firstDeviceId(): string | null {
    const row = raw
      .prepare("SELECT device_id FROM accounts WHERE device_id IS NOT NULL AND device_id <> '' ORDER BY created_at ASC LIMIT 1")
      .get() as { device_id: string } | undefined;
    return row ? row.device_id : null;
  }

  /**
   * 版本号按号固定，且只升不降。
   *
   * 为什么不能直接用客户端报的：device_id 是按号固定的（一个号 = 一台设备），
   * 而版本号如果跟着客户端走，同一个 device_id 上就会出现
   * 2.1.300 -> 2.1.290 -> 2.1.300 这种**物理上不可能**的模式
   * —— 真机自动更新只会往前走，没人会退回旧版。
   * 多人共用一个号池时必然撞上，所以在这里钉住。
   */
  function ensureCcVersion(id: string, seen: string | null): string {
    const row = raw.prepare("SELECT cc_version FROM accounts WHERE id = ?").get(...bind([id])) as
      | { cc_version: string | null }
      | undefined;
    const stored = row?.cc_version ?? null;
    const { use, update } = pickVersion(stored, seen);
    if (update) {
      raw
        .prepare("UPDATE accounts SET cc_version = ?, updated_at = ? WHERE id = ?")
        .run(...bind([use, Math.floor(Date.now() / 1000), id]));
    }
    return use;
  }

  function clearExhausted(id: string): void {
    raw
      .prepare(
        "UPDATE accounts SET status = 'active', exhausted_until = NULL, exhausted_reason = NULL, error_count = 0, last_error = NULL, updated_at = ? WHERE id = ?"
      )
      .run(...bind([Math.floor(Date.now() / 1000), id]));
  }

  function saveUsage(id: string, usage: UsageSnapshot): void {
    raw
      .prepare("UPDATE accounts SET usage_json = ?, usage_at = ?, updated_at = ? WHERE id = ?")
      .run(...bind([JSON.stringify(usage), usage.fetchedAt, Math.floor(Date.now() / 1000), id]));
  }

  function saveRateLimit(id: string, rl: RateLimitObservation): void {
    acc.where({ id }).update({ rate_limit_json: JSON.stringify(rl), updated_at: nowSec() });
  }

  return {
    setStatus,
    markOk,
    markError,
    bumpRequest,
    clearCooldowns,
    countByStatus,
    markExhausted,
    reviveDue,
    clearExhausted,
    ensureDeviceId,
    firstDeviceId,
    ensureCcVersion,
    saveUsage,
    saveRateLimit
  };
}
