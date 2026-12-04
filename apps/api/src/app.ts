import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import Fastify from "fastify";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import fastifyStatic from "@fastify/static";
import fastifyCookie from "@fastify/cookie";

import type { GatewayRuntime } from "@claudegate/core/src/server.ts";

import { registerAdminRoutes } from "./routes/admin.ts";
import { registerSessionRoutes } from "./routes/session.ts";
import { registerTemplateRoutes } from "./routes/templates.ts";
import { createTemplateRegistry } from "./templates/registry.ts";
import { createSessions, createSettingsSessionStore, isSafeMethod, CSRF_HEADER } from "./session.ts";

/**
 * 把 core 的运行时挂到 Fastify 上。
 *
 * 设计取舍（见 docs/rewrite-fastify-naiveui.md §4.1）：
 *   - **路由归 Fastify**：路由在这里显式注册，Fastify 负责 method/path 匹配、
 *     404、生命周期钩子。这不是套壳 —— printRoutes() 能看到完整路由表。
 *   - **处理器归 core**：每条数据面路由 hijack 之后把原始 req/res 交给
 *     runtime.handler，由 core 继续做鉴权、号池调度、指纹注入、流式转发。
 *   - 为什么必须 hijack：/v1/messages 是 SSE，要真流式；响应头顺序与大小写要原样；
 *     还要拿原始 socket。走 Fastify 的 reply 序列化会把这些全破坏掉。
 *
 * HTTP 面分三块：
 *   · /api/*        控制台接口，Cookie 会话鉴权
 *   · <PANEL_PATH>  控制台静态产物（模板系统）
 *   · 其余          core 的数据面与契约端点
 */
export interface AppOptions {
  /** 大 prompt 是常态，默认 64MB */
  bodyLimit?: number;
}

const NL = String.fromCharCode(10);

export function createApp(runtime: GatewayRuntime, opts: AppOptions = {}): FastifyInstance {
  const cfg = runtime.cfg;
  /** 控制台挂载路径，默认 /panel，可由 PANEL_PATH 改 */
  const panel = cfg.panelPath;

  const app = Fastify({
    logger: false,
    bodyLimit: opts.bodyLimit ?? 64 * 1024 * 1024,
    /*
     * 必须关掉：core 的路由表里 GET 与 HEAD /api/hello 是同一条路径的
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

  /* Cookie 解析交给框架，别自己 split(";") */
  void app.register(fastifyCookie);

  const sessions = createSessions(cfg.secret, createSettingsSessionStore(runtime.ctx.settings));

  /*
   * ===== 控制台鉴权 =====
   * 一条钩子覆盖整个 /api/*：验 Cookie 票据，不验请求头里的密钥。
   * 密钥只在 POST /api/session 那一次出现。
   */
  app.addHook("onRequest", async (req: FastifyRequest, reply: FastifyReply) => {
    const url = (req.raw.url ?? "").split("?")[0] ?? "";
    if (!url.startsWith("/api/")) return;

    /* 这两个必须无鉴权：
       · /api/hello 是 Claude Code 网关契约点名的端点，也是 Docker 健康检查打的地址
       · /api/session 自己就是登录入口，不能要求先登录 */
    if (url === "/api/session" || url === "/api/hello") return;

    if (!sessions.verify(req)) {
      await reply.code(401).send({ error: { message: "未登录或会话已过期", code: "unauthorized" } });
      return;
    }

    /* CSRF 第二道闸：跨站表单设不了自定义头。SameSite=Strict 已经挡住大部分，
       这一条挡住那些浏览器策略宽松的边角情况。 */
    if (!isSafeMethod(req.method) && req.headers[CSRF_HEADER] === undefined) {
      await reply.code(403).send({ error: { message: "缺少 " + CSRF_HEADER + " 头", code: "csrf_required" } });
      return;
    }

    /* 快到期就顺手换一张（滑动续期） */
    if (sessions.shouldRenew(req)) sessions.issue(req, reply);
  });

  /**
   * 把请求原样交给 core。hijack 之后 Fastify 不再碰这个 reply，
   * core 写的每一个字节、每一个头都会原样出去 —— 这是指纹能保住的前提。
   */
  function bridge(req: FastifyRequest, reply: FastifyReply): void {
    reply.hijack();
    const res = reply.raw;
    runtime.handler(req.raw, res).catch((e: unknown) => {
      runtime.log.error(
        "request handler crashed: " + (e instanceof Error && e.stack ? e.stack : String(e))
      );
      if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" });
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

  /* ===== 控制台接口 ===== */
  registerSessionRoutes(app, runtime, sessions);
  registerAdminRoutes(app, runtime);

  /* ===== 模板系统 ===== */
  const builtinDir = process.env.WEB_DIST
    ? process.env.WEB_DIST
    : fileURLToPath(new URL("../../web/dist/", import.meta.url));
  const userTemplatesDir = path.join(cfg.dataDir, "templates");

  const registry = createTemplateRegistry({
    builtinDir,
    userDir: userTemplatesDir,
    mountPrefix: panel,
    settings: runtime.ctx.settings
  });
  registry.userDir();

  registerTemplateRoutes(app, runtime, registry);

  const mountOf = (id: string): string => panel + "/t/" + id + "/";

  /**
   * 读模板的外壳 HTML，并注入 <base href="<挂载点>/">。
   *
   * 注入这条是为了 history 路由：产物用相对资源路径（Vite base "./"），
   * 深链 /panel/t/default/accounts 的相对目录是 /panel/t/default/，还算对；
   * 但 /panel/t/default/a/b 就会算成 .../a/assets/x.js 而 404。
   * 有了 <base>，不管 URL 多深，./assets/x.js 都解析到挂载点下。
   * 于是「产物挂哪都能跑」和「URL 里没有 #」这两件事可以同时成立。
   */
  function shellHtml(id: string): string | null {
    const entry = registry.get(id);
    if (!entry) return null;
    let html: string;
    try {
      html = fs.readFileSync(path.join(entry.dir, "index.html"), "utf8");
    } catch {
      return null;
    }
    const tag = '<base href="' + mountOf(entry.id) + '">';
    if (/<base\s/i.test(html)) return html.replace(/<base[^>]*>/i, tag);
    return html.replace(/<head([^>]*)>/i, "<head$1>" + NL + "  " + tag);
  }

  /* 404 的文案保持 Fastify 那种「哪个方法哪个路径」的格式 —— 排查时有用 */
  const jsonNotFound = (reply: FastifyReply, method = "", urlPath = ""): unknown =>
    reply.code(404).send({
      error: { message: "Route " + method + ":" + urlPath + " not found", code: "not_found" }
    });

  /**
   * 深链回退：路径看着不像文件就当作前端路由，回外壳。
   *
   * 手工判断扩展名而不是一律回外壳 —— 否则一个拼错的 .js 会拿到 index.html，
   * 浏览器把 HTML 当 JS 解析，报一堆无关的语法错，排查起来很费劲。
   */
  const looksLikeFile = (urlPath: string): boolean => /\.[a-z0-9]{1,8}$/i.test(urlPath);

  const cacheHeaders = (res: { header(k: string, v: string): unknown }, filePath: string): void => {
    if (filePath.endsWith("index.html")) res.header("cache-control", "no-store");
    else res.header("cache-control", "public, max-age=31536000, immutable");
  };

  const serveShell = (id: string, reply: FastifyReply): unknown => {
    const html = shellHtml(id);
    if (html === null) return jsonNotFound(reply);
    return reply.header("cache-control", "no-store").type("text/html; charset=utf-8").send(html);
  };

  /*
   * 注意 index 是开着的：/panel/t/default/ 这个「入口」由 static 直接出 index.html，
   * **不带** <base href>。这是对的 —— 入口 URL 本身就在挂载点下，相对路径
   * ./assets/x.js 本来就解析到 /panel/t/default/assets/x.js。
   * 只有深链（/panel/t/default/accounts）才需要 <base>，而深链一定经过
   * setNotFoundHandler → serveShell，那里会注入。
   */
  if (fs.existsSync(builtinDir)) {
    void app.register(fastifyStatic, {
      root: builtinDir,
      prefix: panel + "/t/default/",
      index: ["index.html"],
      setHeaders(res, filePath) {
        cacheHeaders(res, filePath);
      }
    });
  } else {
    runtime.log.warn("内置控制台产物不存在（" + builtinDir + "）：先跑 npm run build");
  }

  /* 用户模板：热扫描，丢个目录进去就能用。
     index: ["index.html"] 让 <前缀>/t/<id>/ 直接出外壳。
     静态段 /t/default/* 比通配 /t/* 更具体，不会互相遮住。 */
  void app.register(fastifyStatic, {
    root: userTemplatesDir,
    prefix: panel + "/t/",
    index: ["index.html"],
    decorateReply: false,
    setHeaders(res, filePath) {
      cacheHeaders(res, filePath);
    }
  });

  /*
   * 深链回退只有这一处 —— @fastify/static 找不到文件时会 callNotFound()，
   * 落到这里来。不能在两个 child scope 里各设一个：Fastify 的 not-found 处理器
   * 按前缀登记，两个都没写 prefix 的 scope 都算 '/'，第二次就报
   * "Not found handler already set for Fastify instance with prefix: '/'"。
   */
  app.setNotFoundHandler((req: FastifyRequest, reply: FastifyReply) => {
    const urlPath = (req.raw.url ?? "").split("?")[0] ?? "";

    /* 像是请求一个具体文件（带扩展名）就是真 404，别拿 HTML 糊弄过去 ——
       否则拼错的 .js 会让浏览器把 HTML 当 JS 解析，报一堆无关语法错 */
    if (looksLikeFile(urlPath)) return jsonNotFound(reply, req.method, urlPath);

    const tplPrefix = panel + "/t/";
    if (urlPath.startsWith(tplPrefix)) {
      const id = (urlPath.slice(tplPrefix.length).split("/")[0] ?? "").trim();
      if (id && id !== "default") return serveShell(id, reply);
      if (id === "default") return serveShell("default", reply);
    }

    return jsonNotFound(reply, req.method, urlPath);
  });

  /* 挂载点本身：跳到当前激活的模板 */
  const toActive = (_req: FastifyRequest, reply: FastifyReply): unknown =>
    reply.header("cache-control", "no-store").redirect(mountOf(registry.activeId()), 302);
  app.get(panel, toActive);
  app.get(panel + "/", toActive);

  /* 模板根不带斜杠时补一个 —— 相对资源路径要靠 <id>/ 结尾的 URL 才算得对 */
  app.get(panel + "/t/:id", (req: FastifyRequest, reply: FastifyReply) => {
    const id = String((req.params as Record<string, string>).id ?? "");
    return reply.redirect(mountOf(id), 302);
  });


  /* 根路径：默认跳到控制台；把面板路径改隐蔽了就该关掉这个跳转 */
  if (cfg.panelRootRedirect) {
    app.get("/", (_req: FastifyRequest, reply: FastifyReply) => reply.redirect(panel, 302));
  } else {
    app.get("/", (req: FastifyRequest, reply: FastifyReply) =>
      jsonNotFound(reply, req.method, (req.raw.url ?? "/").split("?")[0] ?? "/"));
  }
  app.get("/favicon.ico", (_req: FastifyRequest, reply: FastifyReply) => reply.code(204).send());

  /*
   * 长连接 + 大 prompt，但避免 fd 被无限占用。
   * 这几项原本设在 core 的 http.Server 上，现在 server 归 Fastify，挪到这里。
   */
  app.server.headersTimeout = 0;
  app.server.requestTimeout = 0;
  app.server.keepAliveTimeout = 120000;
  app.server.maxRequestsPerSocket = 0;

  runtime.log.info(
    "control panel: " + panel +
    (cfg.panelRootRedirect ? "（/ 会跳过去）" : "（/ 不跳转）") +
    " · templates: " + registry.list().map((x) => x.id).join(", ") +
    "（当前 " + registry.activeId() + "，用户模板 " + userTemplatesDir + "）"
  );

  return app;
}
