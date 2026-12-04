import fs from "node:fs";
import { fileURLToPath } from "node:url";

import Fastify from "fastify";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import fastifyStatic from "@fastify/static";
import type { GatewayRuntime } from "@claudegate/core/src/server.ts";

import { registerAdminRoutes } from "./routes/admin.ts";

/**
 * 把 core 的运行时挂到 Fastify 上。
 *
 * 设计取舍（见 docs/rewrite-fastify-naiveui.md §4.1）：
 *   - **路由归 Fastify**：路由在这里显式注册，Fastify 负责 method/path 匹配、
 *     404、生命周期钩子。这不是套壳 —— printRoutes() 能看到完整路由表。
 *   - **处理器归 core**：每条路由 hijack 之后把原始 req/res 交给 runtime.handler，
 *     由 core 继续做鉴权、号池调度、指纹注入、流式转发。
 *   - 为什么必须 hijack：/v1/messages 是 SSE，要真流式；响应头顺序与大小写要原样；
 *     还要拿原始 socket。走 Fastify 的 reply 序列化会把这些全破坏掉。
 */
export interface AppOptions {
  /** 大 prompt 是常态，默认 64MB */
  bodyLimit?: number;
}

export function createApp(runtime: GatewayRuntime, opts: AppOptions = {}): FastifyInstance {
  const app = Fastify({
    logger: false,
    bodyLimit: opts.bodyLimit ?? 64 * 1024 * 1024,
    /*
     * 必须关掉：core 的路由表里 GET /api/hello 与 HEAD /api/hello 是同一条路径的
     * 两条独立路由，Fastify 默认会给 GET 自动补一条 HEAD，撞车报
     * FST_ERR_ROUTE_METHOD_ALREADY_DECLARED。
     */
    exposeHeadRoutes: false
  });

  /*
   * ===== 不消费请求体 =====
   * Fastify 在进处理器之前就跑内容类型解析。只注册 "*" 解析器不够 ——
   * 内置的 application/json 比 "*" 更具体、优先级更高，会先把 body 读走，
   * 而且顺手做 JSON 校验，非 JSON 的 body 直接回 400 FST_ERR_CTP_INVALID_JSON_BODY。
   * 必须先把内置的全摘掉。实测见 apps/api/spike.ts。
   */
  app.removeAllContentTypeParsers();
  app.addContentTypeParser("*", (_req, payload, done) => {
    done(null, payload);
  });

  /**
   * 把请求原样交给 core。
   *
   * hijack 之后 Fastify 不再碰这个 reply，所以 core 写的每一个字节、每一个头
   * 都会原样出去 —— 这是指纹能保住的前提。
   */
  function bridge(req: FastifyRequest, reply: FastifyReply): void {
    reply.hijack();
    const res = reply.raw;
    runtime.handler(req.raw, res).catch((e: unknown) => {
      runtime.log.error(
        "request handler crashed: " + (e instanceof Error && e.stack ? e.stack : String(e))
      );
      if (!res.headersSent) {
        res.writeHead(500, { "content-type": "application/json" });
      }
      try {
        res.end();
      } catch {
        /* 已经断了 */
      }
    });
  }

  for (const r of runtime.routes.public) {
    app.route({ method: r.method as "GET", url: r.path, handler: bridge });
  }
  for (const r of runtime.routes.api) {
    app.route({ method: r.method as "POST", url: r.path, handler: bridge });
  }

  /* 控制台 REST 接口（/api/*），带自己的管理员令牌钩子 */
  registerAdminRoutes(app, runtime);

  /*
   * 控制台前端：apps/web 的 Vue 产物，挂在 /panel 下。
   *
   * 路由用 hash 模式，所以只需要 /panel 与 /panel/assets/*，不用做 SPA 深链回退。
   * 资源文件名带内容指纹，可以 immutable 长缓存；外壳 index.html 必须 no-store，
   * 否则发版后浏览器还拿着旧的资源清单去要旧文件。
   */
  const webDist = process.env.WEB_DIST
    ? process.env.WEB_DIST
    : fileURLToPath(new URL("../../web/dist/", import.meta.url));

  if (fs.existsSync(webDist)) {
    void app.register(fastifyStatic, {
      root: webDist,
      prefix: "/panel/",
      index: false,
      /* @fastify/static v11 这里给的是 FastifyReply，不是原始 res */
      setHeaders(res, filePath) {
        if (filePath.endsWith("index.html")) {
          res.header("cache-control", "no-store");
        } else {
          res.header("cache-control", "public, max-age=31536000, immutable");
        }
      }
    });
    /* /panel 与 /panel/ 都要给 —— 只登记前者的话，手输带斜杠会撞上
       @fastify/static 的目录保护回 403 */
    const sendShell = (_req: FastifyRequest, reply: FastifyReply): unknown =>
      reply.header("cache-control", "no-store").sendFile("index.html");
    app.get("/panel", sendShell);
    app.get("/panel/", sendShell);
  } else {
    runtime.log.warn(
      "控制台产物不存在（" + webDist + "）：先跑 npm -w @claudegate/web run build，/panel 将不可用"
    );
  }

  /*
   * 长连接 + 大 prompt，但避免 fd 被无限占用。
   * 这几项原本设在 core 的 http.Server 上，现在 server 归 Fastify，挪到这里。
   */
  app.server.headersTimeout = 0;
  app.server.requestTimeout = 0;
  app.server.keepAliveTimeout = 120000;
  app.server.maxRequestsPerSocket = 0;

  return app;
}
