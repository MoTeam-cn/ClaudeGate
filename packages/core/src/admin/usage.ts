import type { Account, GatewayContext } from "#core/types";
import { L } from "#core/i18n/log";
import { fetchOauthUsage } from "#core/pool/usage";
import { fetchOauthProfile, profileLabel } from "#core/pool/profile";
import type { UsageRefresh } from "#core/admin/types";

/** 名字还是系统给的占位符？（这种才值得去上游补真名） */
export function isPlaceholderLabel(label: string): boolean {
  const t = label.trim();
  return (
    /^账号\s*\d+$/.test(t) ||
    t === "OAuth 账号" ||
    t === "Console Key" ||
    t === "从 credential.json 迁移" ||
    /^[0-9a-f]{8}$/.test(t)
  );
}

/**
 * 查一次额度并落库；用量接口明说窗口 rejected 就封印到重置时刻。
 * account.usage 与 oauth.finish（加号后自动查）共用这一份，别让封印逻辑长成两套。
 *
 * 做成工厂是因为它要被 AdminDeps 传出去 —— 处理器从闭包里搬走后拿不到 ctx 了。
 */
export function createRefreshUsage(ctx: GatewayContext) {
  const { cfg, accounts } = ctx;
  /* 实际只用到这两个字段（log 经闭包转发）—— 见 server.ts 的提前装配 */

  /** 额度接口 401 = access_token 过期或被吊销（不是「查不到额度」） */
  const isAuthError = (err: string | null | undefined): boolean => !!err && /\b401\b/.test(err);

  return async function refreshUsage(input: Account, timeoutMs = 15000): Promise<UsageRefresh> {
    let acc = input;
    let snap = await fetchOauthUsage(cfg, acc, timeoutMs);

    /*
     * 额度接口回 401 时先换票再重试一次。
     *
     * 以前这里直接把 "HTTP 401" 当成「查询失败」记进 last_error，于是面板上
     * 一个明明能用的号显示成「额度查询失败」，而真正的问题是 access_token 过期了 ——
     * 后台巡检要等到 expires_at 到点才换票，中间这段时间全在报假错。
     */
    if (!snap.ok && isAuthError(snap.error) && acc.refreshToken) {
      try {
        const fresh = await ctx.credentials.refreshNow(acc);
        if (fresh.accessToken && fresh.accessToken !== acc.accessToken) {
          acc = fresh;
          snap = await fetchOauthUsage(cfg, acc, timeoutMs);
          ctx.log.info(L("panel.tokenRefreshedForUsage", { id: acc.id }));
        }
      } catch {
        /* 换票失败就保留原始 401，真因比「刷新失败」更有用 */
      }
    }

    accounts.saveUsage(acc.id, snap);

    /*
     * 顺手把档案拉回来，补两样东西：真名、档位。
     *
     * 档位（pro / max / ultra）以前只从用量接口的 subscription_type 取，
     * 而那个接口经常不返回这个字段 —— 于是面板上「档位」永远是 null。
     * 档案接口（/api/oauth/claude_cli/roles 之类）有完整的 plan_display_name /
     * rate_limit_tier，是更靠谱的来源。名字是占位或是档位缺失时都值得拉一次。
     */
    if (acc.kind === "oauth" && acc.accessToken && (isPlaceholderLabel(acc.label) || !acc.plan)) {
      const prof = await fetchOauthProfile(cfg, acc.accessToken, 8000);
      if (prof) {
        const patch: Record<string, unknown> = {};
        const name = profileLabel(prof);
        if (name && isPlaceholderLabel(acc.label)) {
          patch.label = name;
          ctx.log.info(L("panel.accountRenamed", { id: acc.id, name }));
        }
        if (prof.email && !acc.email) patch.email = prof.email;
        const plan = prof.planDisplayName ?? prof.subscriptionType;
        if (plan) {
          patch.plan = plan;
          patch.planAt = Date.now();
        }
        if (Object.keys(patch).length) accounts.update(acc.id, patch as never);
      }
    }

    let sealed: number | null = null;
    const fullNames: string[] = [];
    if (snap.ok) {
      const nowSec = Math.floor(Date.now() / 1000);
      for (const [name, w] of Object.entries(snap.windows)) {
        if (w.status !== "rejected") continue;
        const at = w.resetsAt && w.resetsAt > nowSec ? w.resetsAt : nowSec + 5 * 3600;
        /* utilization 有 0-1 与 0-100 两种量纲，统一成百分数再给人看 */
        const pct = w.utilization === null || w.utilization === undefined
          ? null
          : w.utilization <= 1 ? Math.round(w.utilization * 100) : Math.round(w.utilization);
        fullNames.push(pct === null ? name : name + " " + pct + "%");
        /* 取**最晚**的那个：打满的窗口里，最后恢复的那个才是真正的约束。
           之前取 min 会让「7 天打满、5 小时没打满」的号按 5 小时重置放出来，
           放出来立刻就又撞墙 */
        sealed = sealed === null ? at : Math.max(sealed, at);
      }
      if (sealed !== null) {
        /* 认得出窗口就按它的重置封（最多 7 天），不再一刀切 6 小时 */
        const capped = Math.min(sealed, nowSec + 7 * 24 * 3600);
        accounts.markExhausted(
          acc.id,
          "用量接口显示窗口已 rejected（" + fullNames.join("、") + "）",
          capped,
          { code: "usage_window_rejected", params: { windows: fullNames.join("、") } }
        );
        sealed = capped;
      }
    }
    return { snap, sealedUntil: sealed };
  };
}
