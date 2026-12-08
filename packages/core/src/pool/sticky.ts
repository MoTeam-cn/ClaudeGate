import type { Account } from "#core/types";
import type { SettingsStore } from "#core/store/settings";

/**
 * 会话粘性存储。
 *
 * 从 scheduler 里拆出来是因为这块有自己的一套规则：静默过期、钉住不老化、
 * 跨重启保留、面板要能读能改。塞在调度器里会让两边都难读。
 *
 * 「粘性」= 某个会话（session-id 或 API Key 兜底）认准一个账号。
 * 「钉住」= 你在面板上手动指定的关系，它不参与任何自动清理。
 */
export interface StickyEntry {
  accountId: string;
  /** 最近一次用到它的时刻（用于清理与 sticky 模式的静默过期） */
  at: number;
  /** 这段粘性是从什么时候开始的（balanced 模式下按它计算窗口） */
  since: number;
  /** 给人看的名字与来源 —— 面板要能回答「这是哪个会话」 */
  label: string;
  source: StickySource;
  /** 手动钉住：不参与静默过期，也不受 balanced 窗口限制 */
  pinned: boolean;
}

export type StickySource = "session" | "key" | "anon";

/** 面板用：一条粘性关系现在长什么样 */
export interface StickyView {
  sessionKey: string;
  label: string;
  source: StickySource;
  accountId: string | null;
  accountLabel: string | null;
  since: number;
  at: number;
  pinned: boolean;
}

const PINS_KEY = "sessionPins";

export const UNNAMED: Record<StickySource, string> = {
  session: "未命名会话",
  key: "API Key",
  anon: "匿名调用"
};

export interface StickyStore {
  get(key: string): StickyEntry | undefined;
  set(key: string, entry: StickyEntry): void;
  drop(key: string): void;
  size(): number;
  all(): Array<[string, StickyEntry]>;
  /** 按最近使用排序的视图（面板直接渲染） */
  entries(accounts: Account[]): StickyView[];
  pin(key: string, accountId: string, label: string | undefined, accounts: Account[]): StickyView | null;
  unpin(key: string): void;
  clear(): void;
  /** 静默过期 + 上限淘汰；钉住的两者都跳过 */
  prune(now: number, idleMs: number, max: number): void;
}

export function createStickyStore(settings: SettingsStore | null): StickyStore {
  const map = new Map<string, StickyEntry>();

  function persist(): void {
    if (!settings) return;
    try {
      const out: Record<string, { accountId: string; label: string; since: number }> = {};
      for (const [key, v] of map) {
        if (v.pinned) out[key] = { accountId: v.accountId, label: v.label, since: v.since };
      }
      settings.set(PINS_KEY, JSON.stringify(out));
    } catch {
      /* 落库失败不影响当前进程里的调度 —— 下次启动丢绑定，但不该拖垮请求 */
    }
  }

  function restore(): void {
    if (!settings) return;
    try {
      const raw = settings.get(PINS_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Record<string, { accountId: string; label?: string; since?: number }>;
      const now = Date.now();
      for (const [key, v] of Object.entries(parsed)) {
        if (!v?.accountId) continue;
        map.set(key, {
          accountId: v.accountId,
          at: now,
          since: v.since ?? now,
          label: v.label || UNNAMED.session,
          source: "session",
          pinned: true
        });
      }
    } catch {
      /* 存坏了就当没有 */
    }
  }

  restore();

  return {
    get: (key) => map.get(key),
    set: (key, entry) => {
      map.set(key, entry);
    },
    drop: (key) => {
      map.delete(key);
    },
    size: () => map.size,
    all: () => [...map.entries()],

    entries(accounts) {
      const byId = new Map(accounts.map((a) => [a.id, a] as const));
      return [...map.entries()]
        .map(([sessionKey, v]) => ({
          sessionKey,
          label: v.label,
          source: v.source,
          accountId: v.accountId,
          accountLabel: byId.get(v.accountId)?.label ?? null,
          since: v.since,
          at: v.at,
          pinned: v.pinned
        }))
        .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.at - a.at);
    },

    pin(key, accountId, label, accounts) {
      if (!accounts.some((a) => a.id === accountId)) return null;
      const now = Date.now();
      const prev = map.get(key);
      map.set(key, {
        accountId,
        at: now,
        since: now,
        label: label || prev?.label || UNNAMED.session,
        source: prev?.source ?? "session",
        pinned: true
      });
      persist();
      return {
        sessionKey: key,
        label: label || prev?.label || UNNAMED.session,
        source: prev?.source ?? "session",
        accountId,
        accountLabel: accounts.find((a) => a.id === accountId)?.label ?? null,
        since: now,
        at: now,
        pinned: true
      };
    },

    unpin(key) {
      const cur = map.get(key);
      if (!cur || !cur.pinned) return;
      /* 解锁后保留当前账号作为普通粘性，下次自动调度会自然收敛 */
      cur.pinned = false;
      cur.since = Date.now();
      persist();
    },

    clear() {
      map.clear();
      persist();
    },

    prune(now, idleMs, max) {
      for (const [k, v] of map) {
        if (!v.pinned && now - v.at > idleMs) map.delete(k);
      }
      if (map.size <= max) return;
      /* 超上限时优先淘汰自动生成的，钉住的一条都不动 */
      const auto = [...map.entries()].filter(([, v]) => !v.pinned).sort((a, b) => a[1].at - b[1].at);
      const over = map.size - max;
      for (const [k] of auto.slice(0, over)) map.delete(k);
    }
  };
}
