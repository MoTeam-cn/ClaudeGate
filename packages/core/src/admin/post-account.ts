import { sendJson } from "#core/http/respond";
import { L } from "#core/i18n/log";
import { clampInt } from "#core/utils";
import { fetchOauthProfile, profileLabel } from "#core/pool/profile";
import type { Account } from "#core/types";
import type { IncomingMessage, ServerResponse } from "node:http";
import { asBool, publicAccount, str } from "#core/admin/views";
import type { AdminDeps } from "#core/admin/types";

/** account.* 与 oauth.* 的 POST 动作。处理了返回 true，没处理返回 false */
export async function postAccount(
  deps: AdminDeps,
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  action: string,
  body: Record<string, unknown>
): Promise<boolean> {
  const { cfg, accounts, settings } = deps.ctx;

  switch (action) {
    case "account.create": {
      const kind = str(body.kind, "apikey") === "oauth" ? "oauth" : "apikey";
      const secret = str(body.secret).trim();
      if (!secret) {
        sendJson(res, 400, { error: { message: "secret 不能为空", code: "invalid_input" } });
        return true;
      }
      const label = str(body.label).trim() || (kind === "apikey" ? "Console Key" : "OAuth 账号");
      const acc = accounts.create(
        kind === "apikey"
          ? { label, kind, apiKey: secret }
          : { label, kind, refreshToken: secret, clientId: cfg.oauthClientId }
      );
      deps.ctx.log.info(L("panel.accountCreated", { id: acc.id, kind }));
      sendJson(res, 200, { ok: true, data: publicAccount(acc) });
      return true;
    }

    /*
     * 刷新账号信息：拉档案（真名 / 邮箱 / 套餐）+ 查一次额度。
     * 跟「查用量」的区别是这里**强制**拉档案 —— 老号的备注名是建号时瞎填的默认值，
     * 那些值不一定长得像占位符，靠 refreshUsage 里的启发式补不全，得手动刷一次。
     */
    case "account.refresh": {
      const one = str(body.id).trim();
      const all = accounts.list();
      const targets = one ? all.filter((x) => x.id === one) : all;
      if (one && !targets.length) {
        sendJson(res, 404, { error: { message: "账号不存在", code: "not_found" } });
        return true;
      }
      const out: Array<Record<string, unknown>> = [];
      for (const before of targets) {
        /*
         * 手动刷新要先把票换掉。
         *
         * 以前这里只看 acc.accessToken 有没有值 —— 粘贴 refresh_token 建出来的号
         * 建号时拿不到 access_token，于是点「刷新」永远只回一句「先去查一次用量」，
         * 用户点了半天什么也没发生。停用的号同理：后台巡检以前也跳过它们，
         * 票早过期了，手动点也不会换。这里主动换一次，顺带把过期情况兜住。
         */
        let acc = before;
        /* 禁用的号彻底不管（不换票）；停用的照换 —— 启用时要是新鲜票 */
        if (acc.kind === "oauth" && acc.refreshToken && acc.status !== "disabled") {
          try {
            acc = await deps.ctx.credentials.refreshNow(acc);
          } catch {
            /* 换票失败不致命，下面照常按现有 access_token 试一次 */
          }
        }
        let name: string | null = null;
        let email: string | null = null;
        let plan: string | null = null;
        let profileError: string | null = null;
        if (acc.kind === "oauth") {
          if (!acc.accessToken) {
            profileError = "这个号还没有 access_token（refresh_token 换票也失败了，看一眼 last_error）";
          } else {
            const prof = await fetchOauthProfile(cfg, acc.accessToken, 10000);
            if (!prof) {
              profileError = "档案接口没返回可用数据";
            } else {
              name = profileLabel(prof);
              email = prof.email;
              plan = prof.planDisplayName ?? prof.subscriptionType;
              const patch: Record<string, unknown> = {};
              if (name) patch.label = name;
              if (email) patch.email = email;
              /* 档位存下来：以后即使用量接口不返回 subscription_type，面板也有得显示 */
              if (plan) {
                patch.plan = plan;
                patch.planAt = Date.now();
              }
              if (Object.keys(patch).length) accounts.update(acc.id, patch as never);
            }
          }
        } else {
          profileError = "Console Key 没有档案接口，只能查额度";
        }
        const fresh = accounts.get(acc.id) ?? acc;
        let usageOk: boolean | null = null;
        let usageError: string | null = null;
        try {
          const r = await deps.refreshUsage(fresh, 15000);
          usageOk = r.snap.ok;
          usageError = r.snap.ok ? null : (r.snap.error ?? "查询失败");
        } catch (e) {
          usageError = e instanceof Error ? e.message : String(e);
        }
        const after = accounts.get(acc.id) ?? fresh;
        out.push({
          id: acc.id,
          before: acc.label,
          label: after.label,
          email: after.email,
          plan: after.usage?.subscriptionType ?? plan,
          profileError,
          usageOk,
          usageError
        });
      }
      deps.ctx.log.info(L("panel.accountRefreshed", { n: out.length }));
      sendJson(res, 200, { ok: true, data: { refreshed: out.length, results: out } });
      return true;
    }

    case "account.batch": {
      const kind = str(body.kind, "apikey") === "oauth" ? "oauth" : "apikey";
      const raw = str(body.lines);
      const lines = raw
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter((s) => s && !s.startsWith("#"));
      let created = 0;
      const errors: string[] = [];
      for (const line of lines) {
        const parts = line.split("|").map((s) => s.trim());
        const label = parts.length > 1 ? parts[0] : "";
        const secret = parts.length > 1 ? parts[1] : parts[0];
        if (!secret) continue;
        try {
          accounts.create(
            kind === "apikey"
              ? { label: label || "Console Key", kind, apiKey: secret }
              : { label: label || "OAuth 账号", kind, refreshToken: secret, clientId: cfg.oauthClientId }
          );
          created += 1;
        } catch (e) {
          errors.push(secret.slice(0, 10) + "...: " + (e instanceof Error ? e.message : String(e)));
        }
      }
      deps.ctx.log.info(L("panel.batchImport", { created, failed: errors.length }));
      sendJson(res, 200, { ok: true, data: { created, failed: errors.length, errors: errors.slice(0, 20) } });
      return true;
    }

    case "account.update": {
      const id = str(body.id);
      const patch: Record<string, unknown> = {};
      if (body.label !== undefined) patch.label = str(body.label);
      if (body.weight !== undefined) patch.weight = clampInt(body.weight, 1, 1, 10);
      if (body.status !== undefined) {
        const s = str(body.status);
        /*
         * 这里是白名单，漏一个值就会被**静默丢弃** —— 前端点了「停用」不会报错，
         * 只是什么都没发生。上一版加 suspended 时差点就栽在这（现在有断言盯着）。
         */
        if (s === "active" || s === "disabled" || s === "suspended" || s === "error") patch.status = s;
      }
      const next = accounts.update(id, patch as never);
      /* 手动启用要把「额度耗尽」的封印一并解除 */
      if (body.status === "active") accounts.clearExhausted(id);
      if (!next) {
        sendJson(res, 404, { error: { message: "账号不存在", code: "not_found" } });
        return true;
      }
      sendJson(res, 200, { ok: true, data: publicAccount(next) });
      return true;
    }

    case "account.delete": {
      const id = str(body.id);
      const ok = accounts.remove(id);
      deps.ctx.log.info(L("panel.accountDeleted", { id }));
      sendJson(res, ok ? 200 : 404, ok ? { ok: true } : { error: { message: "账号不存在", code: "not_found" } });
      return true;
    }

    case "account.revive": {
      const id = str(body.id);
      const all = asBool(body.all);
      if (all) {
        const list = accounts.list().filter((a) => a.status === "exhausted");
        for (const a of list) accounts.clearExhausted(a.id);
        deps.ctx.log.info(L("panel.revivedAll", { n: list.length }));
        sendJson(res, 200, { ok: true, data: { revived: list.length } });
        return true;
      }
      const before = accounts.get(id);
      if (!before) {
        sendJson(res, 404, { error: { message: "账号不存在", code: "not_found" } });
        return true;
      }
      accounts.clearExhausted(id);
      deps.ctx.log.info(L("panel.revivedOne", { id }));
      sendJson(res, 200, { ok: true, data: { revived: 1 } });
      return true;
    }

    case "account.usage": {
      const all = asBool(body.all);
      const id = str(body.id);
      const targets: Account[] = all ? accounts.list() : accounts.list().filter((a) => a.id === id);
      if (!targets.length) {
        sendJson(res, 404, { error: { message: "账号不存在", code: "not_found" } });
        return true;
      }
      const results: Array<Record<string, unknown>> = [];
      for (const acc of targets) {
        const { snap, sealedUntil } = await deps.refreshUsage(acc);
        results.push({ id: acc.id, label: acc.label, sealedUntil, ...snap });
      }
      deps.ctx.log.info(L("panel.usageQueried", { n: results.length }));
      sendJson(res, 200, { ok: true, data: results });
      return true;
    }

    /*
     * 刷新凭证：强制换一次 access_token，不看剩余有效期。
     *
     * 平时令牌由后台巡检自动维护（pool/refresh-loop.ts），这个按钮是给
     * 「怀疑令牌坏了 / 刚在别处登出导致 refresh_token 轮换过 / 巡检报了错」
     * 这些情况留的手动入口。单个与全部都支持。
     */
    case "account.token": {
      const all = asBool(body.all);
      const id = str(body.id).trim();
      const tr = deps.ctx.tokenRefresh;

      if (all) {
        const out = await tr.sweep(true);
        deps.ctx.log.info(L("panel.tokenRefreshAll", { ok: out.refreshed, failed: out.failed }));
        sendJson(res, 200, { ok: true, data: out });
        return true;
      }

      if (!id) {
        sendJson(res, 400, { error: { message: "缺少账号 id", code: "bad_request" } });
        return true;
      }
      if (!accounts.get(id)) {
        sendJson(res, 404, { error: { message: "账号不存在", code: "not_found" } });
        return true;
      }
      const out = await tr.refreshOne(id);
      const one = out.results[0] ?? null;
      deps.ctx.log.info(L("panel.tokenRefreshOne", { id, ok: String(one?.ok ?? false) }));
      sendJson(res, 200, { ok: true, data: one });
      return true;
    }

    /*
     * 指定「全池共用」用哪个号已经有的 device_id。
     * 场景：单 IP 小号池，先在 A 号上跑出了一段时间的指纹，加 B 号时希望 B 也报 A 的那台设备 ——
     * 而不是让网关凭空生成一个新的（那样 A、B 同时换设备，更可疑）。
     */
    case "account.shareDevice": {
      const id = str(body.id);
      const acc = accounts.get(id);
      if (!acc) {
        sendJson(res, 404, { ok: false, error: "账号不存在" });
        return true;
      }
      const dev = acc.deviceId;
      if (!dev) {
        sendJson(res, 400, { ok: false, error: "这个号还没有 device_id（它还没成功转发过），没法拿来做共用指纹" });
        return true;
      }
      settings.set("sharedDeviceId", dev);
      cfg.deviceIdMode = "shared";
      sendJson(res, 200, { ok: true, data: { sharedDeviceId: dev, deviceIdMode: cfg.deviceIdMode } });
      return true;
    }

    case "account.reset": {
      const id = str(body.id);
      const all = asBool(body.all);
      if (all) {
        accounts.clearCooldowns();
        sendJson(res, 200, { ok: true, data: { cleared: "all" } });
        return true;
      }
      accounts.markOk(id);
      sendJson(res, 200, { ok: true, data: { cleared: id } });
      return true;
    }

    default:
      return false;
  }
}
