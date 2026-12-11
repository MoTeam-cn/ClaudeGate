import { dbTable } from "#core/store/orm/index";
import type { Database } from "#core/store/db";

/**
 * 键值设置。
 *
 * 走 ORM：这张表只有三列，但「存在就更新、不存在就插入」以前是手写的
 * ON CONFLICT 语句 —— 改列名时那种 SQL 最容易漏改。
 */
export interface SettingsStore {
  all(): Record<string, string>;
  get(key: string, fallback?: string): string | undefined;
  set(key: string, value: string): void;
  setMany(patch: Record<string, string>): void;
  remove(key: string): void;
}

interface SettingRow extends Record<string, unknown> {
  key: string;
  value: string;
  updated_at: number;
}

export function createSettingsStore(db: Database): SettingsStore {
  const table = dbTable<SettingRow>(db, "settings");
  const now = (): number => Math.floor(Date.now() / 1000);

  function all(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const r of table.find()) out[r.key] = r.value;
    return out;
  }

  function get(key: string, fallback?: string): string | undefined {
    const row = table.where({ key }).first();
    return row ? row.value : fallback;
  }

  function set(key: string, value: string): void {
    const cur = table.where({ key }).first();
    if (cur) table.where({ key }).update({ value, updated_at: now() });
    else table.insert({ key, value, updated_at: now() });
  }

  function setMany(patch: Record<string, string>): void {
    /* 整批要么全成要么全不成 —— 面板一次改十几项时不能只落一半 */
    db.raw.exec("BEGIN");
    try {
      for (const k of Object.keys(patch)) set(k, patch[k]);
      db.raw.exec("COMMIT");
    } catch (e) {
      try {
        db.raw.exec("ROLLBACK");
      } catch {
        /* 已经回滚过 */
      }
      throw e;
    }
  }

  function remove(key: string): void {
    table.where({ key }).remove();
  }

  return { all, get, set, setMany, remove };
}
