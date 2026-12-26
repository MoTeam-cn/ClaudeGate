import { Readable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import { handleGet } from "@claudegate/core/src/admin/get.ts";
import { handlePost } from "@claudegate/core/src/admin/post.ts";
import { createRefreshUsage } from "@claudegate/core/src/admin/usage.ts";
import type { AdminDeps } from "@claudegate/core/src/admin/types.ts";
import type { GatewayRuntime } from "@claudegate/core/src/server.ts";
import { toCode } from "#api/i18n";
import { body as envelope, fail } from "#api/reply";

/**
 * 控制台的 REST 接口。
 *
 * 做法：**不重写**那 34 个 action 处理器，而是把它们包一层 ——
 * 每次调用给一个假 res 把 JSON 截下来，再用 REST 路径路由出去。
 *
 * 理由是那 34 个处理器里全是业务细节（账号状态怎么置、额度窗口 rejected 怎么封印、
 * Key 配额怎么算、重新授权怎么清状态），重写一遍只会引入漂移；而它们对外只需要
 * 两样东西：一个能读 body 的 req、一个能写 JSON 的 res，两样都能低成本伪造。
 *
 * 于是 REST 只是外壳，行为与老 /panel/api?action= 完全一致 —— 这也是 Phase 2/3
 * 能保证「改框架不改语义」的办法。
 */

interface Captured {
  status: number;
  headers: Record<string, string>;
  body: string;
}

/** 截获 core 处理器写出来的 JSON */
function capture(): { res: ServerResponse; done: Promise<Captured> } {
  let settle: (v: Captured) => void = () => {};
  const done = new Promise<Captured>((r) => {
    settle = r;
  });

  const headers: Record<string, string> = {};
  const fake = {
    statusCode: 200,
    headersSent: false,
    writeHead(code: number, hdrs?: Record<string, string | number>): unknown {
      this.statusCode = code;
      this.headersSent = true;
      if (hdrs) for (const k of Object.keys(hdrs)) headers[k.toLowerCase()] = String(hdrs[k]);
      return this;
    },
    setHeader(k: string, v: string | number): unknown {
      headers[k.toLowerCase()] = String(v);
      return this;
    },
    getHeader(k: string): string | undefined {
      return headers[k.toLowerCase()];
    },
    write(chunk: unknown): boolean {
      /* 面板接口不该出现流式响应，真出现就是接错线了 */
      if (chunk) throw new Error("admin api 不该写流式响应");
      return true;
    },
    end(body?: unknown): void {
      this.headersSent = true;
      settle({ status: this.statusCode, headers, body: body === undefined || body === null ? "" : String(body) });
    }
  };

  return { res: fake as unknown as ServerResponse, done };
}

interface Mapping {
  method: "GET" | "POST" | "PATCH" | "DELETE";
  url: string;
  action: string;
  /** 把 :id 这类路径参数并进 body —— core 的处理器只认 body.id */
  fromParams?: string[];
}

const ROUTES: Mapping[] = [
  /* 概览 */
  { method: "GET", url: "/api/overview", action: "overview" },
  /* net.ipcheck 与 models.limits 在 core 里是 POST 处理器（post-misc.ts），别写成 GET */
  { method: "POST", url: "/api/net/ipcheck", action: "net.ipcheck" },

  /* 账号 */
  { method: "GET", url: "/api/accounts", action: "accounts" },
  { method: "GET", url: "/api/accounts/export", action: "account.export" },
  /* ---- 面板「数据库」/「文件」页 ---- */
  { method: "GET", url: "/api/db/schema", action: "db.schema" },
  { method: "POST", url: "/api/db/query", action: "db.query" },
  { method: "GET", url: "/api/files/roots", action: "files.roots" },
  { method: "GET", url: "/api/files", action: "files.list" },
  { method: "GET", url: "/api/files/read", action: "files.read" },
  { method: "GET", url: "/api/accounts/token-state", action: "account.tokenState" },
  { method: "POST", url: "/api/accounts", action: "account.create" },
  { method: "POST", url: "/api/accounts/batch", action: "account.batch" },
  { method: "POST", url: "/api/accounts/token", action: "account.token" },
  { method: "POST", url: "/api/accounts/usage", action: "account.usage" },
  { method: "PATCH", url: "/api/accounts/:id", action: "account.update", fromParams: ["id"] },
  { method: "DELETE", url: "/api/accounts/:id", action: "account.delete", fromParams: ["id"] },
  { method: "POST", url: "/api/accounts/:id/refresh", action: "account.refresh", fromParams: ["id"] },
  { method: "POST", url: "/api/accounts/:id/token", action: "account.token", fromParams: ["id"] },
  { method: "POST", url: "/api/accounts/:id/usage", action: "account.usage", fromParams: ["id"] },
  { method: "POST", url: "/api/accounts/:id/revive", action: "account.revive", fromParams: ["id"] },
  { method: "POST", url: "/api/accounts/:id/reset", action: "account.reset", fromParams: ["id"] },
  { method: "POST", url: "/api/accounts/:id/device-share", action: "account.shareDevice", fromParams: ["id"] },

  /* OAuth */
  { method: "POST", url: "/api/oauth/start", action: "oauth.start" },
  { method: "POST", url: "/api/oauth/finish", action: "oauth.finish" },
  { method: "POST", url: "/api/oauth/relogin/start", action: "oauth.relogin.start" },
  { method: "POST", url: "/api/oauth/relogin/finish", action: "oauth.relogin.finish" },

  /* API Key */
  { method: "GET", url: "/api/keys", action: "keys" },
  { method: "POST", url: "/api/keys", action: "key.create" },
  { method: "PATCH", url: "/api/keys/:id", action: "key.update", fromParams: ["id"] },
  { method: "DELETE", url: "/api/keys/:id", action: "key.delete", fromParams: ["id"] },
  { method: "POST", url: "/api/keys/:id/reset", action: "key.reset", fromParams: ["id"] },

  /* 日志 */
  { method: "GET", url: "/api/logs/requests", action: "logs.requests" },
  { method: "GET", url: "/api/logs/runtime", action: "logs.runtime" },
  { method: "POST", url: "/api/logs/prune", action: "logs.prune" },

  /* 模型 */
  { method: "GET", url: "/api/models", action: "models.status" },
  /* models.limits（读）与 models.limits.save（写）在 core 里都是 POST，路径必须分开 */
  { method: "POST", url: "/api/models/limits/read", action: "models.limits" },
  { method: "POST", url: "/api/models/limits", action: "models.limits.save" },
  { method: "POST", url: "/api/models/refresh", action: "models.refresh" },
  { method: "POST", url: "/api/models/disable", action: "models.disable" },

  /* 设置与管理员密钥 */
  /* 定价与账本 */
  { method: "GET", url: "/api/pricing", action: "pricing" },
  { method: "POST", url: "/api/pricing/refresh", action: "pricing.refresh" },
  { method: "POST", url: "/api/pricing/set", action: "pricing.set" },
  { method: "POST", url: "/api/pricing/reset", action: "pricing.reset" },
  { method: "POST", url: "/api/pricing/import", action: "pricing.import" },
  { method: "POST", url: "/api/pricing/test", action: "pricing.test" },
  { method: "GET", url: "/api/usage/money", action: "usage.money" },

  /* 告警 */
  { method: "GET", url: "/api/alerts/rules", action: "alerts.rules" },
  { method: "POST", url: "/api/alerts/rules", action: "alerts.saveRule" },
  { method: "DELETE", url: "/api/alerts/rules/:id", action: "alerts.deleteRule", fromParams: ["id"] },
  { method: "GET", url: "/api/alerts/events", action: "alerts.events" },
  { method: "POST", url: "/api/alerts/channels", action: "alerts.saveChannel" },
  { method: "DELETE", url: "/api/alerts/channels/:id", action: "alerts.deleteChannel", fromParams: ["id"] },
  { method: "POST", url: "/api/alerts/test", action: "alerts.test" },
  { method: "POST", url: "/api/alerts/check", action: "alerts.check" },

  /* 风控信号 + 请求下钻 + 额度洞察 + 出站探测 */
  { method: "GET", url: "/api/signals/failures", action: "signals.failures" },
  { method: "GET", url: "/api/signals/anomalies", action: "signals.anomalies" },
  { method: "GET", url: "/api/signals/timeline", action: "signals.timeline" },
  { method: "GET", url: "/api/logs/request", action: "logs.request" },
  { method: "GET", url: "/api/usage/insight", action: "usage.insight" },
  { method: "GET", url: "/api/usage/insight/one", action: "usage.insight.one" },
  { method: "GET", url: "/api/probe/egress", action: "probe.egress" },

  /* 认证风控：封禁名单 / 解封 / 失败 Top IP */
  { method: "GET", url: "/api/security/auth", action: "security.auth" },
  { method: "POST", url: "/api/security/auth/unblock", action: "security.auth.unblock" },

  /* 备份 */
  { method: "GET", url: "/api/backup", action: "backup" },
  { method: "POST", url: "/api/backup/run", action: "backup.run" },
  { method: "POST", url: "/api/backup/save", action: "backup.save" },

  /* 会话粘性调度板 */
  { method: "GET", url: "/api/scheduler/sticky", action: "scheduler.sticky" },
  { method: "POST", url: "/api/scheduler/sticky/pin", action: "sticky.pin" },
  { method: "POST", url: "/api/scheduler/sticky/unpin", action: "sticky.unpin" },
  { method: "POST", url: "/api/scheduler/sticky/unpin-all", action: "sticky.unpinAll" },
  { method: "POST", url: "/api/probe/run", action: "probe.run" },

  { method: "GET", url: "/api/settings", action: "settings" },
  { method: "POST", url: "/api/settings", action: "settings.save" },
  { method: "GET", url: "/api/admin/key", action: "admin.keyinfo" },
  { method: "POST", url: "/api/admin/key/reset", action: "admin.keyreset" }
];

export function registerAdminRoutes(app: FastifyInstance, runtime: GatewayRuntime): void {
  const deps: AdminDeps = { ctx: runtime.ctx, refreshUsage: createRefreshUsage(runtime.ctx) };

  /*
   * 鉴权不在这里 —— apps/api/src/app.ts 有一条覆盖整个 /api/* 的 onRequest 钩子，
   * 校验 Authorization 里的会话票据（见 session.ts）。这里只负责把 REST 路径翻成 action，
   * 并把 core 的 {ok,data} / {ok,error} 翻译成统一的 {code,data,msg,time,rid} 信封。
   */

  function urlOf(req: FastifyRequest): URL {
    return new URL(req.raw.url ?? "/", "http://localhost");
  }

  for (const m of ROUTES) {
    app.route({
      method: m.method,
      url: m.url,
      handler: async (req: FastifyRequest, reply: FastifyReply) => {
        const { res, done } = capture();
        try {
          if (m.method === "GET") {
            await handleGet(deps, req.raw, res, urlOf(req), m.action);
          } else {
            await handlePost(deps, await bodyRequest(req, m.fromParams), res, urlOf(req), m.action);
          }
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          runtime.log.error("admin api error (" + m.method + " " + m.url + "): " + msg);
          return fail(req, reply, "INTERNAL_ERROR", 500, msg);
        }
        const out = await done;
        /* 处理器只写 JSON，别的形态说明接错线了 */
        const parsed = parseJson(out.body);
        if (parsed === null) {
          return fail(req, reply, "INTERNAL_ERROR", 500, "处理器返回的不是 JSON");
        }

        const status = out.status >= 400 ? out.status : 200;
        if (parsed.ok === true) {
          /*
           * 大部分处理器回 { ok, data }，但 logs.requests / logs.runtime 几个
           * 把结果摊在顶层（{ ok, rows, total }）。两种都得能出去：
           * 有 data 字段就用它，没有就把除 ok 之外的全当数据。
           * 前端因此只需要认一种结果，不用为某几个接口写特例。
           */
          const data = "data" in parsed ? parsed.data : omitOk(parsed);
          return reply.code(status).send(envelope(req, "OK", data as unknown));
        }

        const err = (parsed.error ?? {}) as { code?: unknown; message?: unknown };
        const coreMsg = typeof err.message === "string" ? err.message : undefined;
        return reply
          .code(status)
          .send(envelope(req, toCode(err.code), null, coreMsg));
      }
    });
  }
}

/** 把处理器写出来的字符串解析成对象；不是 JSON 就返回 null */
function parseJson(text: string): Record<string, unknown> | null {
  if (!text.trim()) return { ok: true };
  try {
    const v = JSON.parse(text) as unknown;
    if (v && typeof v === "object" && !Array.isArray(v)) return v as Record<string, unknown>;
    return null;
  } catch {
    return null;
  }
}

/** 把 { ok, rows, total } 变成 { rows, total } */
function omitOk(src: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(src)) if (k !== "ok") out[k] = src[k];
  return out;
}

/**
 * 造一个「body 里已经并好路径参数」的等价 req。
 *
 * handlePost 内部会 readJson(req) 读流，所以不能先把原始流读掉再把它传进去 ——
 * 那样它只会拿到空串。做法是：先读原始 body，与路径参数合并，
 * 再把合并结果重新包成一条 Readable 当作 req 交进去。
 * core 的 readBody 只用到 on/off/destroy，Readable 全都满足。
 */
async function bodyRequest(req: FastifyRequest, fromParams?: string[]): Promise<IncomingMessage> {
  const text = await readRawText(req);
  let parsed: Record<string, unknown> = {};
  if (text.trim()) {
    try {
      const v = JSON.parse(text) as unknown;
      if (v && typeof v === "object" && !Array.isArray(v)) parsed = v as Record<string, unknown>;
    } catch {
      throw new Error("请求体不是合法 JSON");
    }
  }

  const params = (req.params as Record<string, string> | undefined) ?? {};
  if (fromParams) for (const k of fromParams) parsed[k] = params[k] ?? "";

  const fake = Readable.from([Buffer.from(JSON.stringify(parsed))]) as unknown as IncomingMessage;
  /* 把真实连接的 headers / socket 挂上去：处理器可能要看协议、来源地址、x-request-id
     （面板「数据库」页就靠这个判断要不要脱敏）。之前只给了流，一读 headers 就炸。 */
  Object.assign(fake, {
    headers: req.raw.headers,
    socket: req.raw.socket,
    method: req.raw.method,
    url: req.raw.url
  });
  return fake;
}

/**
 * 把原始请求体读成文本。
 *
 * 优先用 preParsing 缓存下来的 rawBody —— 那时为了算签名已经把流读成了 Buffer，
 * 原始 req.raw 已 readableEnded，再去监听只会拿到空串（登录会因此报「参数不合法」）。
 */
function readRawText(req: FastifyRequest): Promise<string> {
  const cached = (req as FastifyRequest & { rawBody?: Buffer }).rawBody;
  if (cached && cached.length) return Promise.resolve(cached.toString("utf8"));
  const raw = req.raw as unknown as { readableEnded?: boolean };
  if (raw.readableEnded) return Promise.resolve("");
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    const onData = (c: Buffer): void => { chunks.push(c); };
    const onEnd = (): void => { cleanup(); resolve(Buffer.concat(chunks).toString("utf8")); };
    const onErr = (): void => { cleanup(); resolve(""); };
    function cleanup(): void {
      req.raw.off("data", onData);
      req.raw.off("end", onEnd);
      req.raw.off("error", onErr);
    }
    req.raw.on("data", onData);
    req.raw.on("end", onEnd);
    req.raw.on("error", onErr);
  });
}
