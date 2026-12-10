import fs from "node:fs";
import path from "node:path";

import { L } from "#core/i18n/log";

import type { Config, Logger } from "#core/types";
import type { Database } from "#core/store/db";
import type { SettingsStore } from "#core/store/settings";

/**
 * 自动备份。
 *
 * 账号、Key、设置是真正不能丢的东西 —— 日志可以重来，这些丢了就是重新配一遍。
 * 备份用 VACUUM INTO 而不是拷文件：WAL 模式下 gateway.db 本身可能缺最近一段
 * 已提交的数据（那部分还在 -wal 里），VACUUM INTO 会把它折进快照。
 *
 * 默认每天凌晨 4 点跑一次、留最近 3 份。时间与份数都能在面板里改。
 */
export interface BackupFile {
  name: string;
  bytes: number;
  at: number;
}

export interface BackupState {
  enabled: boolean;
  /** 每天几点（0-23） */
  hour: number;
  keep: number;
  dir: string;
  lastRunAt: number | null;
  lastFile: string | null;
  lastError: string | null;
  nextRunAt: number | null;
  files: BackupFile[];
}

export interface BackupLoop {
  start(): void;
  stop(): void;
  state(): BackupState;
  run(): Promise<BackupFile>;
}

const SETTINGS = {
  enabled: "backupEnabled",
  hour: "backupHour",
  keep: "backupKeep"
} as const;

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

function stamp(d: Date): string {
  return (
    d.getFullYear() +
    pad(d.getMonth() + 1) +
    pad(d.getDate()) +
    "-" +
    pad(d.getHours()) +
    pad(d.getMinutes()) +
    pad(d.getSeconds())
  );
}

export function createBackupLoop(cfg: Config, db: Database, settings: SettingsStore, log: Logger): BackupLoop {
  const dir = path.join(cfg.dataDir, "backups");
  let timer: NodeJS.Timeout | null = null;
  let lastRunAt: number | null = null;
  let lastFile: string | null = null;
  let lastError: string | null = null;
  let nextRunAt: number | null = null;

  function conf(): { enabled: boolean; hour: number; keep: number } {
    const rawEnabled = settings.get(SETTINGS.enabled);
    const enabled = rawEnabled === undefined ? cfg.backupEnabled : rawEnabled === "on" || rawEnabled === "1" || rawEnabled === "true";
    const hourRaw = Number(settings.get(SETTINGS.hour, String(cfg.backupHour)));
    const keepRaw = Number(settings.get(SETTINGS.keep, String(cfg.backupKeep)));
    return {
      enabled,
      hour: Number.isFinite(hourRaw) ? Math.min(23, Math.max(0, Math.floor(hourRaw))) : 4,
      keep: Number.isFinite(keepRaw) ? Math.min(30, Math.max(1, Math.floor(keepRaw))) : 3
    };
  }

  function list(): BackupFile[] {
    try {
      if (!fs.existsSync(dir)) return [];
      return fs
        .readdirSync(dir)
        .filter((n) => n.endsWith(".db"))
        .map((name) => {
          const st = fs.statSync(path.join(dir, name));
          return { name, bytes: st.size, at: st.mtimeMs };
        })
        .sort((a, b) => b.at - a.at);
    } catch {
      return [];
    }
  }

  /** 只留最近 keep 份 —— 备份把磁盘吃满是比没备份更常见的翻车方式 */
  function prune(keep: number): void {
    const files = list();
    for (const f of files.slice(keep)) {
      try {
        fs.unlinkSync(path.join(dir, f.name));
        log.info(L("backup.pruned", { name: f.name }));
      } catch (e) {
        log.warn(L("backup.pruneFailed", { name: f.name, error: e instanceof Error ? e.message : String(e) }));
      }
    }
  }

  async function run(): Promise<BackupFile> {
    const { keep } = conf();
    const at = new Date();
    /*
     * 文件名到秒 —— 同一秒内连点两次会撞名，撞了就加序号。
     * 不加序号的话 VACUUM INTO 会直接失败（文件已存在），用户看到的是「备份没反应」。
     */
    const base = "gateway-" + stamp(at);
    let name = base + ".db";
    let seq = 2;
    while (fs.existsSync(path.join(dir, name))) {
      name = base + "-" + seq + ".db";
      seq++;
    }
    const file = path.join(dir, name);
    try {
      db.backupTo(file);
      lastRunAt = Date.now();
      lastFile = name;
      lastError = null;
      const st = fs.statSync(file);
      log.info(L("backup.done", { name, kb: Math.round(st.size / 1024) }));
      prune(keep);
      return { name, bytes: st.size, at: st.mtimeMs };
    } catch (e) {
      lastError = e instanceof Error ? e.message : String(e);
      log.error(L("backup.failed", { error: lastError ?? "" }));
      throw e instanceof Error ? e : new Error(String(e));
    }
  }

  function schedule(): void {
    if (timer) clearTimeout(timer);
    timer = null;
    const { enabled, hour } = conf();
    if (!enabled) {
      nextRunAt = null;
      return;
    }
    const now = new Date();
    const next = new Date(now);
    next.setHours(hour, 0, 0, 0);
    if (next.getTime() <= now.getTime()) next.setDate(next.getDate() + 1);
    nextRunAt = next.getTime();
    const delay = Math.max(1000, nextRunAt - now.getTime());
    timer = setTimeout(() => {
      void run()
        .catch(() => undefined)
        .finally(() => schedule());
    }, delay);
    (timer as unknown as { unref?: () => void }).unref?.();
  }

  return {
    start(): void {
      const { enabled, hour, keep } = conf();
      log.info(L("backup.scheduled", { state: enabled ? "on" : "off", hour, keep, dir }));
      schedule();
    },
    stop(): void {
      if (timer) clearTimeout(timer);
      timer = null;
      nextRunAt = null;
    },
    state(): BackupState {
      const { enabled, hour, keep } = conf();
      return { enabled, hour, keep, dir, lastRunAt, lastFile, lastError, nextRunAt, files: list() };
    },
    run
  };
}
