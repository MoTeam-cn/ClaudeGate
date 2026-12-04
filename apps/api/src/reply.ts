import crypto from "node:crypto";

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import { pickLocale, msgFor, toCode } from "./i18n.ts";

/**
 * 控制台接口的统一响应格式。
 *
 *   { "code": "OK", "data": {...}, "msg": "成功", "time": 1796382866123, "rid": "3f2a…" }
 *
 * 五个字段各有各的用处：
 *   code  稳定的机器标识，前端拿它查自己的 i18n 词条（**不直接显示 msg**）
 *   data  业务数据；出错时是 null
 *   msg   给人看的本地化说明，按 Accept-Language 出（curl / 日志 / 非浏览器客户端靠它）
 *   time  服务端毫秒时间戳，排查时序问题用
 *   rid   本次请求的 id，和响应头 x-request-id 一致；用户报「刚才那次失败」时直接给这个
 *
 * HTTP 状态码仍然照常给（401/403/404/500），反向代理和监控认的是它。
 */
export interface Envelope<T> {
  code: string;
  data: T | null;
  msg: string;
  time: number;
  rid: string;
}

declare module "fastify" {
  interface FastifyRequest {
    /** 本次请求的 id，由 onRequest 钩子填 */
    cgRid: string;
  }
}

const RID_HEADER = "x-request-id";

/**
 * 请求 id 钩子。
 * 优先用调用方传的 x-request-id（便于跨服务串起来），没有就发一个。
 * 响应头里回同一份，这样前端出问题时能直接把 rid 贴出来。
 */
export function installRequestId(app: FastifyInstance): void {
  app.addHook("onRequest", async (req: FastifyRequest, reply: FastifyReply) => {
    const incoming = req.headers[RID_HEADER];
    const given = typeof incoming === "string" ? incoming.trim() : "";
    req.cgRid = given && given.length <= 128 ? given : crypto.randomUUID();
    reply.header(RID_HEADER, req.cgRid);
  });
}

export function rid(req: FastifyRequest): string {
  return (req as FastifyRequest & { cgRid?: string }).cgRid ?? "";
}

export function body<T>(req: FastifyRequest, code: string, data: T | null, msg?: string): Envelope<T> {
  const locale = pickLocale(req.headers["accept-language"]);
  return { code, data, msg: msg ?? msgFor(code, locale), time: Date.now(), rid: rid(req) };
}

/** 成功：code 固定 OK，data 原样带走 */
export function ok<T>(req: FastifyRequest, data: T): Envelope<T> {
  return body(req, "OK", data);
}

/**
 * 失败。
 * @param httpStatus HTTP 状态码（401/403/404/500…）
 * @param fallback   没有对应词条时用的原话（一般是 core 给的）
 */
export function fail(
  req: FastifyRequest,
  reply: FastifyReply,
  code: string,
  httpStatus = 400,
  fallback?: string
): FastifyReply {
  return reply.code(httpStatus).send(body(req, toCode(code), null, fallback));
}

/**
 * Fastify 的全局错误兜底。
 *
 * 有了它，处理器里抛出去的东西也不会变成 Fastify 默认的 `{statusCode,error,message}` ——
 * 前端只认一种形状。
 */
export function installErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler((err: unknown, req: FastifyRequest, reply: FastifyReply) => {
    const e = err as { statusCode?: number; code?: unknown; message?: string };
    const status = typeof e.statusCode === "number" ? e.statusCode : 500;
    const code = status === 404 ? "NOT_FOUND" : status >= 500 ? "INTERNAL_ERROR" : toCode(e.code ?? "INVALID_INPUT");
    if (status >= 500) req.log.error(e as Error);
    void reply.code(status).send(body(req, code, null, e.message));
  });
}
