import { sendJson } from "#core/http/respond";
import { setRequestMeta, setTracker } from "#core/http/context";
import { newRequestId } from "#core/ids";
import { applyGuard } from "#core/guard";
import { authenticate, rejectUnauthorized, rejectGuard, rejectQuota, rejectAuthThrottled } from "#core/middleware/auth";
import type { AuthGuard } from "#core/security/auth-guard";
import type { IncomingMessage, ServerResponse } from "node:http";
import type {
  ApiKeyStore, ApiRoute, AuthState, Config, LogStore, Logger,
  PublicRoute, QuotaGuard, RequestMeta, RequestTracker, Scheduler
} from "#core/types";
import { clientIpOf, isOpenaiPath, protocolOf, shouldLogRequest } from "#core/server/helpers";
import type { Metrics } from "#core/store/metrics";

/**
 * 请求分发器的依赖。
 *
 * handler 原本是 createGateway 里的闭包，直接捕获了这些值；
 * 搬出来之后必须显式传进来。publicIndex / apiIndex 是路由表。
 */
export interface DispatcherDeps {
  cfg: Config;
  log: Logger;
  keys: ApiKeyStore;
  logs: LogStore;
  quota: QuotaGuard;
  scheduler: Scheduler;
  publicIndex: Map<string, PublicRoute>;
  apiIndex: Map<string, ApiRoute>;
  metrics: Metrics;
  authGuard: AuthGuard;
}

/** 取一个响应头（node 的 getHeader 可能返回字符串数组） */
function headerOf(res: ServerResponse, name: string): string | null {
  const v = res.getHeader(name);
  if (typeof v === "string") return v.slice(0, 200);
  if (Array.isArray(v)) return v.join(", ").slice(0, 200);
  return null;
}

/**
 * 限流相关响应头快照。
 * 风控分析要回答「同样的号，什么时候开始被限流」，靠的就是这些头的时间序列。
 * 截断到 1KB —— 再长也没人看，但每行日志都存一份会白占空间。
 */
function rateHeaders(res: ServerResponse): string | null {
  try {
    const all = res.getHeaders();
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(all)) {
      if (!k.startsWith("anthropic-ratelimit") && k !== "retry-after") continue;
      out[k] = String(Array.isArray(v) ? v.join(",") : v);
    }
    const text = Object.keys(out).length ? JSON.stringify(out) : "";
    return text ? text.slice(0, 1024) : null;
  } catch {
    return null;
  }
}

export function createDispatcher(deps: DispatcherDeps) {
  const { cfg, log, keys, logs, quota, scheduler, publicIndex, apiIndex, metrics, authGuard } = deps;

async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? "/", "http://" + (req.headers.host ?? "localhost"));
  const pathname = url.pathname;
  const key = (req.method ?? "GET") + " " + pathname;

  const meta: RequestMeta = {
    id: newRequestId(),
    startedAt: Date.now(),
    clientIp: clientIpOf(req, cfg.trustProxy),
    protocol: protocolOf(pathname),
    method: req.method ?? "GET",
    path: pathname,
    reqIdInResponse: cfg.reqIdInResponse
  };
  setRequestMeta(res, meta);

  const tracker: RequestTracker = {
    status: null,
    model: null,
    upstreamModel: null,
    accountId: null,
    accountLabel: null,
    outcome: "ok",
    blockReason: null,
    blockDetail: null,
    stream: false,
    promptTokens: 0,
    completionTokens: 0,
    cacheCreationTokens: 0,
    cacheReadTokens: 0,
    errorMessage: null,
    errorType: null,
    exhaustedUntil: null,
    exhaustedReason: null,
    exhaustedCode: null,
    exhaustedParams: null
  };
  setTracker(res, tracker);

  let authState: AuthState | null = null;
  /**
   * 封禁期内的后续请求：**不逐条写请求日志**（不然一次爆破就能刷爆 request_logs），
   * 只在风控计数里累加；触发封禁的那一条照常落库，能看到「为什么封」。
   */
  let authBlockedSilent = false;
  let finalized = false;

  function finalize(): void {
    if (finalized) return;
    finalized = true;

    const durationMs = Date.now() - meta.startedAt;

    try {
      /* 只统计真正转发出去的请求：被守卫/隐写/配额自己拦下的不占额度，
         否则被拒的请求会不断推高自己的计数，形成自锁 */
      if (authState?.apiKey && tracker.outcome !== "blocked") {
        quota.commit(authState.apiKey, {
          promptTokens: tracker.promptTokens,
          completionTokens: tracker.completionTokens,
          cacheTokens: tracker.cacheCreationTokens + tracker.cacheReadTokens
        });
      }
    } catch (e) {
      log.warn("quota commit failed: " + (e instanceof Error ? e.message : String(e)));
    }

    /*
     * 桶聚合 + 链路：面板概览的 RPM/TPM 曲线与「key → 账号 → 上游」可视化数据源。
     *
     * 只统计**通过鉴权**的请求：
     *   · 没带 key / 错 key / 被认证风控拦下 —— 没有 key、没有出网，不是一条链路；
     *   · /api/hello 健康检查、/admin/api、/oauth/token 这类公共端点也一样 ——
     *     它们以前会被记成「未认证」，Docker 每 30 秒一次健康检查就能把最近 60 条
     *     采样占掉一大半。
     * 鉴权失败的风控信息在「风控信号 → 认证风控」里看，不进这张图。
     */
    if (authState?.ok) metrics.record({
      /*
       * 空值别写 "-"：那是占位符，面板上会真的长出一个叫「-」的节点。
       * 以前只认 apiKey，网关令牌（gw1.*）和透传 Key（sk-ant-*）的请求全被记成
       * 「未认证」—— 那是正常流量，不是「无 key 访问」。
       */
      key:
        authState.apiKey?.name ||
        authState.apiKey?.id ||
        (authState.payload ? "网关令牌" : "") ||
        (authState.passthroughKey ? "透传 Key" : "") ||
        "未认证",
      account: tracker.accountLabel || tracker.accountId || "未分配",
      /*
       * 有没有真的发到上游：
       * 挑到号 = 发出去了；透传（sk-ant- 直连）也算发出去了；
       * 其余（鉴权失败、守卫拦截、配额拒绝）都在本地结束，链路图不该给它们画出口。
       */
      forwarded: !!tracker.accountId || !!authState?.passthroughKey,
      model: tracker.model || "未知模型",
      status: tracker.status ?? (tracker.outcome === "blocked" ? 400 : 0),
      tokensIn: tracker.promptTokens,
      tokensOut: tracker.completionTokens,
      ms: durationMs,
      chain: [
        cfg.guardMode !== "off" ? "guard" : "",
        cfg.stegoMode !== "off" ? "stego" : "",
        cfg.reqIdInResponse !== "off" ? "reqid" : "",
        tracker.stream ? "stream" : ""
      ].filter(Boolean)
    });

    if (tracker.accountId) {
      const st = tracker.status ?? 0;
      if (tracker.exhaustedUntil) {
        /* 额度耗尽和普通限流要分开：这个要禁用账号并等重置，不是冷却几分钟 */
        scheduler.reportExhausted(
          tracker.accountId,
          tracker.exhaustedReason ?? "额度耗尽",
          tracker.exhaustedUntil,
          tracker.exhaustedCode
            ? { code: tracker.exhaustedCode, params: tracker.exhaustedParams ?? undefined }
            : undefined
        );
      } else if (st === 401 || st === 403 || st === 429 || st >= 500) {
        scheduler.reportFailure(tracker.accountId, st, tracker.errorMessage ?? "");
      } else if (st > 0 && st < 400) {
        scheduler.reportSuccess(tracker.accountId);
      }
    }

    if (!shouldLogRequest(meta.path)) return;
    /* 封禁期内的后续请求只计数不落库 —— 否则爆破流量能把请求日志刷满 */
    if (authBlockedSilent) return;

    try {
      logs.writeRequest({
        id: meta.id,
        ts: meta.startedAt,
        clientIp: meta.clientIp,
        apiKeyId: authState?.apiKey?.id ?? null,
        apiKeyName:
          authState?.apiKey?.name ??
          (authState?.payload ? "gateway-token" : authState?.passthroughKey ? "透传 Key" : null),
        protocol: meta.protocol,
        method: meta.method,
        path: meta.path,
        model: tracker.model,
        upstreamModel: tracker.upstreamModel,
        accountId: tracker.accountId,
        accountLabel: tracker.accountLabel,
        status: tracker.status,
        outcome: tracker.outcome,
        blockReason: tracker.blockReason,
        blockDetail: tracker.blockDetail,
        durationMs,
        stream: tracker.stream,
        promptTokens: tracker.promptTokens,
        completionTokens: tracker.completionTokens,
        cacheCreationTokens: tracker.cacheCreationTokens,
        cacheReadTokens: tracker.cacheReadTokens,
        errorMessage: tracker.errorMessage,
        userAgent: String(req.headers["user-agent"] ?? "") || null,
        upstreamRequestId: headerOf(res, "request-id") ?? headerOf(res, "anthropic-request-id"),
        rateLimitSnapshot: rateHeaders(res)
      });
    } catch (e) {
      log.error("request log write failed: " + (e instanceof Error ? e.message : String(e)));
    }
  }

  res.once("close", finalize);

  try {
    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        "access-control-allow-origin": "*",
        "access-control-allow-headers": "*",
        "access-control-allow-methods": "GET,POST,OPTIONS",
        "access-control-max-age": "86400"
      });
      res.end();
      return;
    }

    const pub = publicIndex.get(key);
    if (pub) {
      await pub.handler(req, res, url);
      return;
    }

    const api = apiIndex.get(key);
    if (!api) {
      if (pathname.startsWith("/v1/")) {
        if (isOpenaiPath(pathname)) {
          sendJson(res, 404, {
            error: { message: "unknown endpoint: " + pathname, type: "invalid_request_error", code: "not_found", param: null }
          });
        } else {
          sendJson(res, 404, {
            type: "error",
            error: { type: "not_found_error", message: "unknown endpoint: " + pathname }
          });
        }
      } else {
        sendJson(res, 404, { error: "not found" });
      }
      return;
    }

    const isOpenai = isOpenaiPath(pathname);

    /*
     * 认证风控闸：被封的 IP 在这里就结束，**连 key 都不验**。
     * 先验 key 再判封禁的话，「错 key 429 / 对 key 200」照样是个能试出 key 的 oracle。
     */
    const gate = authGuard.check(meta.clientIp);
    if (gate.blocked) {
      authBlockedSilent = true;
      tracker.outcome = "blocked";
      tracker.blockReason = gate.scope === "global" ? "auth_guard_global" : "auth_guard";
      tracker.blockDetail = "认证失败过多，已暂时限流（还需 " + gate.retryAfterSec + " 秒）";
      tracker.status = 429;
      rejectAuthThrottled(res, isOpenai, gate.retryAfterSec);
      return;
    }

    authState = authenticate(cfg, req, keys);
    if (!authState.ok) {
      const failed = authGuard.fail(meta.clientIp);
      if (failed.blocked) {
        /* 这一条就是踩线的那一次：落库（outcome=blocked）让面板能看到「为什么封」 */
        tracker.outcome = "blocked";
        tracker.blockReason = failed.scope === "global" ? "auth_guard_global" : "auth_guard";
        tracker.blockDetail = "认证失败 " + failed.failures + " 次，已限流 " + failed.retryAfterSec + " 秒";
        tracker.status = 429;
        log.warn(
          "auth guard: " + meta.clientIp + " blocked for " + failed.retryAfterSec +
            "s after " + failed.failures + " failed auth attempts"
        );
        rejectAuthThrottled(res, isOpenai, failed.retryAfterSec);
        return;
      }
      tracker.outcome = "error";
      tracker.errorMessage = authState.reason ?? "unauthorized";
      tracker.status = 401;
      rejectUnauthorized(res, isOpenai, authState.reason ?? "unauthorized");
      return;
    }
    /* 认证成功：清掉这个 IP 的失败窗口（已生效的封禁不受影响，被封的请求走不到这里） */
    authGuard.succeed(meta.clientIp);

    if (authState.apiKey) {
      const decision = quota.check(authState.apiKey);
      if (!decision.ok) {
        tracker.outcome = "blocked";
        tracker.blockReason = decision.code ?? "quota_exceeded";
        tracker.blockDetail = decision.reason ?? null;
        tracker.status = 429;
        log.warn("[" + meta.id + "] quota reject: " + (decision.code ?? ""));
        rejectQuota(res, isOpenai, decision.reason ?? "quota exceeded", decision.code ?? "quota_exceeded");
        return;
      }
    }

    const g = applyGuard(req, authState, cfg, log);
    if (!g.ok) {
      tracker.outcome = "blocked";
      tracker.blockReason = "header_guard_rejected";
      tracker.blockDetail = g.missing.join(", ");
      tracker.status = 403;
      rejectGuard(res, isOpenai, g.missing);
      return;
    }

    /* 守卫后的头写回 req，路由与上游组装都用它 */
    req.headers = g.headers as typeof req.headers;

    await api.handler(req, res, authState, url);
  } catch (e) {
    log.error("[" + meta.id + "] handler error: " + (e instanceof Error && e.stack ? e.stack : String(e)));
    tracker.outcome = "error";
    tracker.errorMessage = e instanceof Error ? e.message : String(e);
    if (!res.headersSent) {
      tracker.status = 500;
      const msg = "internal error: " + (e instanceof Error ? e.message : String(e));
      if (isOpenaiPath(pathname)) {
        sendJson(res, 500, { error: { message: msg, type: "api_error", code: null, param: null } });
      } else {
        sendJson(res, 500, { type: "error", error: { type: "api_error", message: msg } });
      }
    } else {
      try {
        res.end();
      } catch {
        /* 连接已断 */
      }
    }
  }
}

  return handler;
}
