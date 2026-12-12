import type { SessionStore } from "#api/session";

/**
 * 会话存储：把「代次」和「有效的 refresh 票」落在 settings 表里。
 *
 * ===== 为什么是一组票 =====
 *
 * 最早的实现是「全局唯一 jti」：登录登记一个，换票时比对并清空。
 * 它确实让 refresh 票一次性，但代价是**任何第二个会话都会把第一个踢死**：
 *   · 用户开了两个浏览器 / 两个标签页 → 后登录的那个把 jti 覆盖掉
 *   · 换票成功但响应在路上丢了 → jti 已清空，客户端手里那张永远作废
 * 表现出来就是「好好的突然要重新登录」。
 *
 * 现在改成**一组**票（默认最多 16 张）：登录只追加，换票消费掉自己那张。
 * 每张仍然严格一次性 —— 消费即吊销，没有任何重放窗口。
 *
 * ===== 为什么没有「重放宽限期」 =====
 *
 * 中间试过：换过的票 10 分钟内再放行一次，觉得能兜住「响应丢了」。
 * 那是错的，而且错得很严重：重放时会**再发一对新票**，于是一张已经用过、
 * 本该作废的旧票，在 10 分钟内可以无限次换取新的 30 天票 ——
 * 偷到一张旧票等于拿到永久后门（实测重放 10 次，换来 10 张不同的 30 天票）。
 *
 * 现在：消费即吊销。重放一律拒绝，并且单独回一个 REFRESH_REPLAY，
 * 服务端日志写警告 —— 重放通常意味着有人拿到了旧票。
 * 多标签页/多设备不再靠宽限期兜：客户端换票失败会重读 localStorage 拿别人的
 * 新票重试一次（apps/web/src/api/refresh.ts），那里才是正确的位置。
 *
 * 登出 / 换管理员密钥仍然走 bump()：代次 +1，**所有**旧票立刻全废。
 */

/** 同时有效的 refresh 票上限；超了丢最早登记的（正常用户碰不到） */
const MAX_JTIS = 16;
/** 已消费票的记录条数上限，只用于识别重放 */
const MAX_CONSUMED = 64;
/** 已消费记录的保留时长 */
const CONSUMED_TTL_SEC = 3600;

const KEY_GEN = "sessionGen";
/** 老版本的单张票，升级时迁进数组，之后不再读写 */
const KEY_LEGACY = "sessionRefreshJti";
const KEY_LIVE = "sessionRefreshJtis";
const KEY_CONSUMED = "sessionRefreshConsumed";

interface ConsumedEntry {
  n: string;
  at: number;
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

export function createSettingsSessionStore(settings: SettingsLike): SessionStore {
  /* ===== 老数据迁移：单张票 → 数组，只做一次 ===== */
  const legacy = settings.get(KEY_LEGACY, "") ?? "";
  if (legacy) {
    const live = readJson<string[]>(settings, KEY_LIVE, []);
    if (!live.includes(legacy)) live.push(legacy);
    settings.set(KEY_LIVE, JSON.stringify(live.slice(-MAX_JTIS)));
    settings.remove(KEY_LEGACY);
  }

  const readLive = (): string[] => readJson<string[]>(settings, KEY_LIVE, []);
  const readConsumed = (): ConsumedEntry[] =>
    readJson<ConsumedEntry[]>(settings, KEY_CONSUMED, []).filter(
      (e) => typeof e?.n === "string" && typeof e?.at === "number" && e.at > nowSec() - CONSUMED_TTL_SEC
    );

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
    consumeJti(jti: string): "fresh" | "replay" | null {
      if (!jti) return null;
      const live = readLive();
      const at = live.indexOf(jti);
      if (at >= 0) {
        live.splice(at, 1);
        settings.set(KEY_LIVE, JSON.stringify(live));
        /* 记一笔，之后再来就是重放 —— 只用于识别与告警，不会再放行 */
        const consumed = readConsumed().filter((e) => e.n !== jti);
        consumed.push({ n: jti, at: nowSec() });
        settings.set(KEY_CONSUMED, JSON.stringify(consumed.slice(-MAX_CONSUMED)));
        return "fresh";
      }
      if (readConsumed().some((e) => e.n === jti)) return "replay";
      return null;
    },
    clearJtis(): void {
      settings.set(KEY_LIVE, "[]");
      settings.set(KEY_CONSUMED, "[]");
    }
  };
}
