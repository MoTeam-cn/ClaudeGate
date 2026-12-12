import type { SessionStore } from "#api/session";

/**
 * 会话存储：把「代次」和「有效的 refresh 票」落在 settings 表里。
 *
 * ===== 为什么不再只存一张 =====
 *
 * 最早的实现是「全局唯一 jti」：登录登记一个，换票时比对并清空。
 * 它确实让 refresh 票一次性，但代价是**任何第二个会话都会把第一个踢死**：
 *   · 用户开了两个浏览器 / 两个标签页 → 后登录的那个把 jti 覆盖掉
 *   · 面板换票成功但响应在路上丢了 → jti 已清空，客户端手里那张永远作废
 *   · 换票并发重放 → 后到的那个必然 401 → 前端登出
 * 表现出来就是「好好的突然要重新登录」。
 *
 * 现在改成**一组**票（默认最多 16 张），每张仍然一次性：
 *   · 登录只**追加**，不动别人 —— 多设备、多标签页互不干扰
 *   · 换票消费掉自己那张，再追加新的一张
 *   · 消费成功的那张进「宽限期」名单（10 分钟），期间同一张再来一次直接放行：
 *     这不是放松一次性，而是承认「响应可能没送到」——没有这层，一次网络抖动
 *     就等于用户被登出。宽限期过后彻底不认。
 *
 * 登出 / 换管理员密钥仍然走 bump()：代次 +1，**所有**旧票立刻全废。
 */

/** 同时有效的 refresh 票上限；超了丢最早登记的（正常用户碰不到） */
const MAX_JTIS = 16;
/** 换过的票再给多久的宽限 */
const GRACE_SEC = 10 * 60;
/** 宽限名单上限 */
const MAX_GRACE = 16;

const KEY_GEN = "sessionGen";
/** 老版本的单张票，升级时迁进数组，之后不再读写 */
const KEY_LEGACY = "sessionRefreshJti";
const KEY_LIVE = "sessionRefreshJtis";
const KEY_GRACE = "sessionRefreshGrace";

interface GraceEntry {
  n: string;
  until: number;
}

export interface SettingsLike {
  get(key: string, fallback?: string): string | undefined;
  set(key: string, value: string): void;
  remove(key: string): void;
}

const nowSec = (): number => Math.floor(Date.now() / 1000);

function readJson<T>(settings: SettingsLike, key: string, fallback: T): T {
  const raw = settings.get(key, "");
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    /* 手改过 settings 表写坏了，宁可当空的也别让登录挂掉 */
    return fallback;
  }
}

export interface StoreOptions {
  /** 宽限期（秒）；测试里传 0 关掉，好断言「用过就是用过」 */
  graceSec?: number;
}

export function createSettingsSessionStore(settings: SettingsLike, opts: StoreOptions = {}): SessionStore {
  const graceSec = opts.graceSec ?? GRACE_SEC;
  /* ===== 老数据迁移：单张票 → 数组，只做一次 ===== */
  const legacy = settings.get(KEY_LEGACY, "") ?? "";
  if (legacy) {
    const live = readJson<string[]>(settings, KEY_LIVE, []);
    if (!live.includes(legacy)) live.push(legacy);
    settings.set(KEY_LIVE, JSON.stringify(live.slice(-MAX_JTIS)));
    settings.remove(KEY_LEGACY);
  }

  const readLive = (): string[] => readJson<string[]>(settings, KEY_LIVE, []);
  const readGrace = (): GraceEntry[] =>
    readJson<GraceEntry[]>(settings, KEY_GRACE, []).filter((e) => typeof e?.n === "string" && typeof e?.until === "number");

  function gen(): number {
    const raw = Number(settings.get(KEY_GEN, "1") ?? "1");
    return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 1;
  }

  return {
    gen,
    bump(): number {
      const next = gen() + 1;
      settings.set(KEY_GEN, String(next));
      return next;
    },
    registerJti(jti: string): void {
      if (!jti) return;
      const live = readLive().filter((x) => x !== jti);
      live.push(jti);
      settings.set(KEY_LIVE, JSON.stringify(live.slice(-MAX_JTIS)));
    },
    consumeJti(jti: string): "fresh" | "grace" | null {
      if (!jti) return null;
      const live = readLive();
      const at = live.indexOf(jti);
      if (at >= 0) {
        live.splice(at, 1);
        settings.set(KEY_LIVE, JSON.stringify(live));
        const grace = readGrace().filter((e) => e.until > nowSec() && e.n !== jti);
        grace.push({ n: jti, until: nowSec() + graceSec });
        settings.set(KEY_GRACE, JSON.stringify(grace.slice(-MAX_GRACE)));
        return "fresh";
      }
      /* 刚被消费过的：响应可能没送到客户端，宽限期内再放行一次 */
      if (graceSec > 0 && readGrace().some((e) => e.n === jti && e.until > nowSec())) return "grace";
      return null;
    },
    clearJtis(): void {
      settings.set(KEY_LIVE, "[]");
      settings.set(KEY_GRACE, "[]");
    }
  };
}
