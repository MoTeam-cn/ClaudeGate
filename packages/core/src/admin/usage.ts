import type { Account, GatewayContext } from "#core/types";
import { L } from "#core/i18n/log";
import { fetchOauthUsage } from "#core/pool/usage";
import { fetchOauthProfile, profileLabel } from "#core/pool/profile";
import type { UsageRefresh } from "./types.ts";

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

  return async function refreshUsage(acc: Account, timeoutMs = 15000): Promise<UsageRefresh> {
    const snap = await fetchOauthUsage(cfg, acc, timeoutMs);
    accounts.saveUsage(acc.id, snap);

    /* 名字还是占位的话顺手把档案拉回来。
       粘贴 refresh_token 建的号在创建时没有 access_token，只有走到这里才拿得到真名 */
    if (acc.kind === "oauth" && acc.accessToken && isPlaceholderLabel(acc.label)) {
      const prof = await fetchOauthProfile(cfg, acc.accessToken, 8000);
      const name = prof ? profileLabel(prof) : null;
      if (name) {
        const patch: Record<string, unknown> = { label: name };
        if (prof && prof.email && !acc.email) patch.email = prof.email;
        accounts.update(acc.id, patch as never);
        ctx.log.info(L("panel.accountRenamed", { id: acc.id, name }));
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
          capped
        );
        sealed = capped;
      }
    }
    return { snap, sealedUntil: sealed };
  };
}
