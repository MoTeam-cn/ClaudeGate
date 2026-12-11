import { refreshUpstream } from "#core/oauth";
import { nowSec } from "#core/utils";
import type { Account, AccountStore, Config, Logger } from "#core/types";

export interface CredentialManager {
  /** 请求路径上的兜底：临近过期才刷，正常情况下应当由后台巡检提前刷好 */
  ensure(account: Account): Promise<Account>;
  /** 强制刷新，不看剩余时间。后台巡检与面板「刷新凭证」按钮都走这里 */
  refreshNow(account: Account): Promise<Account>;
  /** 这个号该不该刷新了（oauth + 有 refresh_token + 剩余时间不足 leadSec） */
  needsRefresh(account: Account, leadSec?: number): boolean;
  /** 刷新失败后标记，强制下次重新拉 */
  invalidate(accountId: string): void;
  /** 请求路径上真的触发了刷新 —— 说明后台巡检漏了，用于告警 */
  stats(): { requestPathRefreshes: number; lastRequestPathRefreshAt: number | null };
}

/** 请求路径上的提前量。后台巡检比它宽得多，这个值只用于兜底 */
const REFRESH_WINDOW_SEC = 180;

/**
 * 默认提前量：10 分钟。
 * 后台巡检间隔默认 60 秒，10 分钟的提前量能容忍 10 次巡检失败，
 * 足够扛过 FClash 抖动或上游 5xx 连发。
 */
export const DEFAULT_REFRESH_LEAD_SEC = 600;

/** refresh_token 保活间隔：7 天没换过票就强制刷一次 */
const KEEPALIVE_SEC = 7 * 24 * 3600;

export function createCredentialManager(cfg: Config, log: Logger, accounts: AccountStore): CredentialManager {
  const inFlight = new Map<string, Promise<Account>>();
  let requestPathRefreshes = 0;
  let lastRequestPathRefreshAt: number | null = null;

  async function refresh(account: Account): Promise<Account> {
    try {
      const tok = await refreshUpstream(cfg, {
        kind: "oauth",
        /* 旧 access_token 带上：令牌端点部分场景要求请求本身「已登录」，
           只发 refresh_token 会回 UNAUTHORIZED（未登录或会话已过期） */
        access_token: account.accessToken ?? undefined,
        refresh_token: account.refreshToken ?? undefined,
        client_id: account.clientId ?? undefined,
        scope: account.scope ?? undefined
      });
      const expiresAt = nowSec() + (Number(tok.expires_in) || 3600);
      const next = accounts.update(account.id, {
        accessToken: tok.access_token,
        refreshToken: tok.refresh_token ?? account.refreshToken,
        expiresAt,
        lastRefreshedAt: nowSec(),
        scope: tok.scope ?? account.scope
      });
      accounts.markOk(account.id);
      log.info("account token refreshed", { account: account.id, expiresIn: Number(tok.expires_in) || 3600 });
      return next ?? account;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      log.error("account token refresh failed", { account: account.id, error: msg });
      /* 刷新令牌被拒基本等于号废了，拉长冷却让调度器避开 */
      const dead = /invalid_grant|invalid_client|40[13]/.test(msg);
      accounts.markError(account.id, "refresh failed: " + msg, dead ? 30 * 60_000 : 60_000);
      /*
       * setStatus 是整列覆盖 last_error —— 只写「refresh token rejected」的话，
       * 上面 markError 记下的真实原因（HTTP 400 invalid_grant 之类）会被盖掉，
       * 面板上就只剩一句通用文案，没法判断到底是哪种拒绝。必须把详情带过去。
       */
      /*
       * 用户手动设的 disabled / suspended 不能被覆盖：
       * setStatus 是整列覆盖，会把它们写成 error，用户回头想启用时
       * 看到的是一堆「出错」的号，分不清哪个是自己停的。
       */
      if (dead && account.status !== "disabled" && account.status !== "suspended") {
        accounts.setStatus(account.id, "error", "refresh token rejected: " + msg.slice(0, 240));
      }
      return account;
    }
  }

  function needsRefresh(account: Account, leadSec: number = DEFAULT_REFRESH_LEAD_SEC): boolean {
    if (account.kind !== "oauth") return false;
    if (!account.refreshToken) return false;
    /* 禁用（disabled）不刷：那是「彻底不用了」；停用（suspended）照刷，见 refresh-loop 里的说明 */
    if (account.status === "disabled") return false;
    /*
     * 没有 expires_at 的号**必须刷**。
     *
     * 粘贴 refresh_token 建出来的号建号时拿不到 access_token / expires_in，
     * 以前这里 return false —— 意思是「不知道什么时候过期，所以永远不主动刷」，
     * 于是这类号只有被真正用到（请求路径 ensure）才会换票。
     * 长期不用的号就一直躺着，直到 refresh_token 自己过期，然后彻底救不回来
     * （用户看到的就是 Refresh token expired）。
     * 刷一次就会写回 expires_at，之后走正常的时间判断，不会反复刷。
     */
    if (!account.expiresAt) return true;

    /*
     * 保活：太久没换过票就强制刷一次。
     *
     * access_token 的有效期通常 8 小时，正常巡检每 8 小时换一次；
     * 但如果一个号长期没被用到、又被停用/冷却挡在巡检外，
     * refresh_token 本身会被上游按「长期不活跃」判过期（invalid_grant: Refresh token expired）,
     * 那时候再想刷已经没救了。7 天一次的成本极低，换的是「这个号还能救」。
     */
    if (account.lastRefreshedAt && nowSec() - account.lastRefreshedAt > KEEPALIVE_SEC) return true;
    return account.expiresAt - nowSec() <= leadSec;
  }

  async function refreshNow(account: Account): Promise<Account> {
    if (account.kind !== "oauth" || !account.refreshToken) return account;

    const running = inFlight.get(account.id);
    if (running) return running;

    const task = refresh(account).finally(() => inFlight.delete(account.id));
    inFlight.set(account.id, task);
    return task;
  }

  async function ensure(account: Account): Promise<Account> {
    if (account.kind === "apikey") return account;
    /* 走请求路径说明后台巡检没赶上 —— 记一笔，面板能看到 */
    if (account.expiresAt && account.expiresAt - nowSec() > REFRESH_WINDOW_SEC) return account;
    if (!account.refreshToken) return account;

    const running = inFlight.get(account.id);
    if (running) return running;

    requestPathRefreshes++;
    lastRequestPathRefreshAt = Date.now();
    log.warn("token refreshed on request path (background sweep missed it)", { account: account.id });
    return refreshNow(account);
  }

  function invalidate(accountId: string): void {
    inFlight.delete(accountId);
  }

  function stats(): { requestPathRefreshes: number; lastRequestPathRefreshAt: number | null } {
    return { requestPathRefreshes, lastRequestPathRefreshAt };
  }

  return { ensure, refreshNow, needsRefresh, invalidate, stats };
}
