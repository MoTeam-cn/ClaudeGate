import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";

import { autoMigrate, BROKEN_MIGRATIONS, MODELS, SCHEMA_VERSION, type MigrationStep } from "#core/store/schema/index";

export type SqlValue = string | number | bigint | null | Uint8Array;

/** 统一把 undefined / boolean 归一化成 sqlite 能接受的取值 */
export function bind(values: unknown[]): SqlValue[] {
  return values.map((v) => {
    if (v === undefined || v === null) return null;
    if (typeof v === "boolean") return v ? 1 : 0;
    if (typeof v === "number" || typeof v === "bigint" || typeof v === "string") return v;
    if (v instanceof Uint8Array) return v;
    return String(v);
  });
}

export interface Database {
  raw: DatabaseSync;
  /** 库文件绝对路径 */
  file: string;
  /** 这次启动是新建的空库吗（老库不该出现 true） */
  fresh: boolean;
  close(): void;
  /** 本次启动自动迁移做了哪些事（面板「数据库」页会显示） */
  migration(): { steps: MigrationStep[]; version: number };
  /** 备份用的只读一致性快照（VACUUM INTO），不依赖 WAL 是否 checkpoint 过 */
  backupTo(file: string): void;
}

export function openDatabase(dataDir: string, sync: "normal" | "full" = "full"): Database {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, "gateway.db");
  /* 文件在、且不是 0 字节，才算「老库」 */
  const fresh = !fs.existsSync(file) || fs.statSync(file).size === 0;
  const raw = new DatabaseSync(file);

  raw.exec("PRAGMA journal_mode = WAL");
  /*
   * FULL：每次提交都 fsync。NORMAL 在 WAL 下断电可能丢掉「最近若干次提交」
   * （数据库本身仍然一致，不会损坏）。网关写的是日志与账号状态，丢最后几条
   * 账不可接受，而写量本身是批量的（日志按批插入），FULL 的代价被摊薄。
   * 嫌慢可以用 SQLITE_SYNC=normal 换回。
   */
  raw.exec("PRAGMA synchronous = " + (sync === "full" ? "FULL" : "NORMAL"));
  raw.exec("PRAGMA busy_timeout = 5000");
  /* WAL 涨到 16MB 就自动 checkpoint，别让 -wal 无限长 */
  raw.exec("PRAGMA wal_autocheckpoint = 4000");

  const migrated = autoMigrate(raw, MODELS, BROKEN_MIGRATIONS, SCHEMA_VERSION);

  return {
    raw,
    file,
    fresh,
    migration: () => migrated,
    backupTo(file: string): void {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      /*
       * VACUUM INTO 生成一个**一致的、单文件的**快照：
       * 它把 WAL 里尚未 checkpoint 的内容一并折进去 —— 直接拷贝 gateway.db
       * 拿不到那部分数据，这正是「裸拷文件会丢账」的原因。
       */
      raw.exec("VACUUM INTO '" + file.replace(/'/g, "''") + "'");
    },
    close(): void {
      try {
        raw.close();
      } catch {
        /* 已关闭 */
      }
    }
  };
}
