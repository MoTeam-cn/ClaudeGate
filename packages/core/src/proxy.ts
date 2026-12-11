import { buildUpstreamHeaders, upstreamRequest } from "#core/upstream";
import { rewriteUserId, sharedDeviceId } from "#core/userid";
import { bodySessionOf, resolveSessionId } from "#core/session-id";
import { fingerprintSeed } from "#core/guard";
import {
  injectAttributionHeader,
  clientVersion,
  setAttributionVersion,
  rewriteUserAgentVersion
} from "#core/fingerprint/attribution";
import { CC_VERSION } from "#core/constants";
import crypto from "node:crypto";
import { Readable } from "node:stream";
import { collect, decodeStream } from "#core/upstream";
import { classifyUpstreamError } from "#core/pool/observe";
import { isUpstreamError } from "#core/types";
import type { Account, AuthState, GatewayContext, UpstreamOk, UpstreamResult } from "#core/types";
import { L } from "#core/i18n/log";

export interface CallOptions {
  stream?: boolean;
  /** 会话键：同一会话优先复用同一个号 */
  sessionKey?: string;
}

/**
 * 统一的上游调用：从号池挑号 + 注入该号凭据 + 透传 Claude Code 头。
 * 挑不到可用号时返回 no_credential，由路由转成 401 提示去面板加号。
 */
export async function callUpstream(
  ctx: GatewayContext,
  req: import("node:http").IncomingMessage,
  auth: AuthState,
  path: string,
  body: unknown,
  opts: CallOptions = {}
): Promise<UpstreamResult> {
  const cfg = ctx.cfg;
  const sessionKey = opts.sessionKey ?? "default";
  /* 面板「调度板」要能认出这是哪个会话：优先会话头，其次 API Key 名 */
  const sidRaw = req.headers["x-claude-code-session-id"];
  const sid = Array.isArray(sidRaw) ? sidRaw[0] : sidRaw;
  /*
   * 只存会话 id 本身，别加「会话 」这种中文前缀 —— 服务端没有语言上下文，
   * 拼进去之后英文界面就会露中文。前缀由前端按语言补。
   */
  const sessionLabel = sid ? sid.slice(0, 8) : auth.apiKey?.name || "";
  const sessionSource: "session" | "key" | "anon" = sid ? "session" : auth.apiKey ? "key" : "anon";
  const preferred = auth.apiKey?.boundAccountId ?? null;
  const maxAttempts = Math.max(1, cfg.upstreamRetries);
  const tried = new Set<string>();
  /* 每个号只给一次「刷新令牌后同号重试」的机会，防止 401→刷→401 死循环 */
  const refreshTried = new Set<string>();
  let last: UpstreamOk | null = null;

  /*
   * 换号重试。
   *
   * 之前是一次定生死：挑到一个号、上游回 429，整个请求就失败，
   * 那个号还被冷却 60 秒 —— 池子里明明还有别的号，却让调用方吃了个错误。
   * 号池的意义就是这里。
   *
   * 只对「换个号可能就好了」的状态重试：429 / 401 / 403 / 5xx。
   * 400 之类的请求本身有问题，换号也一样，重试只是白烧额度。
   */
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    let account: Account | null = null;
    if (!auth.passthroughKey) {
      account = ctx.scheduler.pick({
        sessionKey,
        sessionLabel,
        sessionSource,
        preferredAccountId: preferred,
        exclude: tried
      });
      if (!account) {
        /* 已经试过、手里有上游的真实响应，就把那个还回去 ——
           它带着上游原话，比一句 no_credential 有用得多 */
        return last ?? noCredential(ctx);
      }
      account = await ctx.credentials.ensure(account);
      tried.add(account.id);
    }

    let result = await sendOnce(ctx, req, auth, path, body, opts, account);
    if (!isUpstreamError(result)) last = result;

    /*
     * 401：令牌失效，不是「这个号不行」。
     *
     * 老做法是换号重试 —— 但根因在令牌，池子里再多个号也只是绕过去，同时把
     * 一个刷一下就能救的号判了罚。现在的顺序：
     *   1. 强制刷一次令牌（单飞，失败会在内部落库成 error）
     *   2. 令牌确实变了 → 用同一个号再发一次
     *   3. 还是 401 → 直接回一个说明白话的 401，让客户端自己重试，不换号、不判罚循环
     */
    if (!isUpstreamError(result) && result.status === 401 && account && !auth.passthroughKey) {
      if (!refreshTried.has(account.id)) {
        refreshTried.add(account.id);
        const fresh = await ctx.credentials.refreshNow(account);
        if (fresh.accessToken !== account.accessToken) {
          ctx.log.warn(L("proxy.retryAfterRefresh", { account: account.label || account.id }));
          result = await sendOnce(ctx, req, auth, path, body, opts, fresh);
          if (!isUpstreamError(result)) last = result;
          if (!isUpstreamError(result) && result.status !== 401) return result;
        }
      }
      if (!isUpstreamError(result) && result.status === 401) {
        return authFailed(ctx, req, account);
      }
    }

    /* 直通模式没有号可换，或者压根没挑到号，都没有重试的余地 */
    if (isUpstreamError(result)) return result;
    if (!account) return result;
    if (!RETRYABLE_STATUS.has(result.status)) return result;
    if (attempt + 1 >= maxAttempts) return result;

    /* 先看看还有没有别的号 —— 没有就别白建一次连接 */
    const next = ctx.scheduler.pick({ sessionKey, preferredAccountId: preferred, exclude: tried });
    if (!next) return result;

    /* 这个号确实不行，当场记下来，别等 finalize（那时候 tracker 已经指向下一个号了）。
       必须用跟路由同一套判定读一遍响应体，否则「额度耗尽」会被降级成普通冷却 ——
       号该封印到重置，结果 60 秒后又被挑出来，来回撞同一个墙。 */
    await penalize(ctx, account.id, result);
    ctx.log.warn(
      "上游 " + result.status + "，换号重试：" + (account.label || account.id) + " -> " + (next.label || next.id)
    );
  }

  /* 理论上到不了这儿（循环里每个分支都 return 了），兜一下 */
  return last ?? noCredential(ctx);
}

/**
 * 放弃某个号之前，把这次上游错误读出来判定一下：是额度耗尽就封印到重置，
 * 否则只做短暂冷却。响应体读完即丢，这次响应本身已经不要了。
 */
async function penalize(ctx: GatewayContext, accountId: string, up: UpstreamOk): Promise<void> {
  let note = null;
  try {
    const buf = await collect(decodeStream(up.raw, up.headers["content-encoding"]), 256 * 1024);
    /* 带上这个号最近的用量：响应头常常不带利用率，靠它才能认准是哪个窗口满了 */
    note = classifyUpstreamError(up, buf.toString("utf8"), up.account?.usage ?? null);
  } catch {
    /* 读不出来就当普通失败，至少别把它漏掉 */
  } finally {
    try { up.raw.resume(); } catch { /* 已经结束了就算了 */ }
  }

  if (note?.rateLimit) ctx.scheduler.observeRateLimit(accountId, note.rateLimit);
  if (note?.exhausted && note.resetAt) {
    ctx.scheduler.reportExhausted(accountId, note.reason || "额度耗尽", note.resetAt, {
      code: note.code ?? "proxy_note",
      params: note.params
    });
    return;
  }
  ctx.scheduler.reportFailure(accountId, up.status, "上游 " + up.status + (note?.message ? " " + note.message.slice(0, 120) : ""));
}

/**
 * 令牌失效时的返回。
 *
 * 不换号、不继续重试 —— 把话说明白交给客户端：
 * 网关已经尝试自动刷新过，若仍 401，多半是这个号的登录态被上游吊销了，
 * 需要在面板里「重新授权」。带 request id，方便对着运行日志查。
 */
function authFailed(
  ctx: GatewayContext,
  req: import("node:http").IncomingMessage,
  account: Account
): UpstreamOk {
  const rid = String(req.headers["x-request-id"] ?? "");
  const who = account.label || account.id;
  const payload = JSON.stringify({
    type: "error",
    error: {
      type: "authentication_error",
      message:
        "网关：账号「" + who + "」的登录凭证已被上游拒绝（HTTP 401）。" +
        "网关已尝试自动刷新令牌，仍然失败，因此不再重试。请稍后重试本次请求；" +
        "若持续报错，请在面板里对该号点「重新授权」。" +
        (rid ? " request_id: " + rid : "")
    }
  });
  ctx.log.error(L("proxy.tokenDead", { who }));
  return {
    status: 401,
    headers: {
      "content-type": "application/json",
      "x-cg-error": "account_token_invalid",
      "x-cg-retryable": "1"
    },
    raw: Readable.from([Buffer.from(payload, "utf8")]),
    account
  };
}

/** 挑不到号时的统一返回。reason 与 retryAfterSec 都来自调度器对池子的实际观察 */
function noCredential(ctx: GatewayContext): UpstreamResult {
  const why = ctx.scheduler.unavailableReason();
  return { error: "no_credential", reason: why.message, retryAfterSec: why.retryAfterSec };
}

/**
 * 换个号可能就好了的状态。400 不在里面：那是请求本身的问题，重试白烧额度。
 * **401 也不在里面** —— 那是这个号的令牌失效，换号解决不了根因（还会白白把一个
 * 本来刷一下就能救的号判罚掉）。401 走下面的`refreshOnceThenFail`：
 * 先刷令牌、同号重发一次，仍失败就把话说清楚交回客户端。
 */
const RETRYABLE_STATUS: ReadonlySet<number> = new Set([403, 429, 500, 502, 503, 504, 529]);

/** 发一次请求。抽出来是为了让重试循环看得清 */
async function sendOnce(
  ctx: GatewayContext,
  req: import("node:http").IncomingMessage,
  auth: AuthState,
  path: string,
  body: unknown,
  opts: CallOptions,
  account: Account | null
): Promise<UpstreamResult> {
  const cfg = ctx.cfg;
  /*
   * 会话 id 先裁决好，头与 body 共用同一个值。
   * 真 Claude Code 的 x-claude-code-session-id 与 metadata.user_id.session_id 是同一个，
   * 之前这里一个是「按 Key 派生、终身不变」，另一个客户端没带时是随机 uuid —— 两边还对不上。
   */
  const sid = resolveSessionId({
    headerSession: req.headers["x-claude-code-session-id"] as string | undefined,
    bodySession: bodySessionOf(body),
    seed: fingerprintSeed(auth),
    accountId: account?.id ?? null,
    ttlSec: cfg.sessionIdTtlSec
  });
  const headers = buildUpstreamHeaders(req, auth, cfg, account, sid.id);
  /* 只兜底不覆盖：真 Claude Code 发的是 accept: application/json，
     替它改成 text/event-stream 会多一个可被识别的差异 */
  if (opts.stream && !Object.keys(headers).some((k) => k.toLowerCase() === "accept")) {
    headers["accept"] = "text/event-stream";
  }

  /*
   * 归因头。官方客户端把它作为 system 的第一段 text 块发出去 ——
   * 不是 HTTP 头，是 body 里的一段文本，所以必须在这里改 body。
   * 缺了它上游看到的就不是一个 Claude Code 客户端。
   */
  /*
   * 版本号：按号固定，且只升不降。
   *
   * device_id 是按号固定的（一个号 = 一台设备），版本号如果跟着客户端走，
   * 同一个 device_id 上就会出现 2.1.300 -> 2.1.290 -> 2.1.300 这种
   * **物理上不可能**的模式 —— 真机自动更新只会往前走，没人会退回旧版。
   * 多人共用一个号池时必然撞上，所以钉在号上。
   */
  const clientVer = clientVersion(req.headers["user-agent"]);
  const pinnedVer = account ? ctx.accounts.ensureCcVersion(account.id, clientVer) : "";
  const ver = pinnedVer || clientVer || CC_VERSION;

  if (cfg.attributionHeader && body && typeof body === "object" && !Array.isArray(body)) {
    const b = body as Record<string, unknown>;
    if (Array.isArray(b.messages) || b.system !== undefined) {
      /*
       * 客户端没带归因头 -> 按钉住的版本注入一份。
       * 客户端自己带了 -> 把 cc_version 段改成钉住的那个，**指纹一起重算**
       * （指纹 = sha256(盐 + 采样 + 版本)，只换版本不换指纹就自相矛盾）。
       * 客户端的 entrypoint 保持不动。
       */
      const injected = injectAttributionHeader(b, ver, { entrypoint: cfg.attributionEntrypoint });
      if (!injected) setAttributionVersion(b, ver);
    }
  }

  /*
   * 版本号一旦被钉住，UA 必须跟着改 —— 否则 cc_version 与 user-agent
   * 报的是两个版本，又成了新的矛盾。后缀（external, cli）原样保留。
   */
  if (clientVer && ver !== clientVer) {
    for (const k of Object.keys(headers)) {
      if (k.toLowerCase() !== "user-agent") continue;
      const cur = headers[k];
      if (typeof cur === "string") headers[k] = rewriteUserAgentVersion(cur, ver);
    }
  }

  /* 一个号固定一个 device_id，别让上游看到同一个号在到处漂 */
  if (account && body && typeof body === "object" && !Array.isArray(body)) {
    /* 一个号固定一个 device_id；DEVICE_ID_MODE=shared 时全池共用同一个 */
    const deviceId = cfg.deviceIdMode === "shared"
      ? sharedDeviceId(ctx.settings, () => ctx.accounts.firstDeviceId())
      : ctx.accounts.ensureDeviceId(account.id);
    const r = rewriteUserId(body as Record<string, unknown>, {
      deviceId,
      accountUuid: account.accountUuid,
      mode: cfg.rewriteUserId,
      createIfMissing: cfg.rewriteUserId !== "off",
      sessionId: sid.id
    });
    if (r.changed) ctx.log.debug?.("user_id: " + r.reason);
  }

  const payload = Buffer.from(JSON.stringify(body), "utf8");
  /* 每次向上游发请求都给这个号记一笔，失败也算 —— 它确实被用掉了一次。
     放在发请求之前：连接层直接抛错（比如代理挂了）时也算，那同样是一次占用。
     以前 bumpRequest 定义了、导出了，但一个调用点都没有，于是 request_count
     永远是建表时的默认值 0，面板「请求」列恒为 0。 */
  if (account) ctx.accounts.bumpRequest(account.id);
  const res = await upstreamRequest(cfg, { method: "POST", path, headers, body: payload });
  return { ...res, account };
}
