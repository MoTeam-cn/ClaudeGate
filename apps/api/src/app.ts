import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import Fastify from "fastify";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import fastifyStatic from "@fastify/static";

import type { GatewayRuntime } from "@claudegate/core/src/server.ts";
import { VERSION } from "./version.ts";

import { registerAdminRoutes } from "./routes/admin.ts";
import { registerUpdateRoutes } from "./routes/update.ts";
import { registerSessionRoutes } from "./routes/session.ts";
import { createSignGuard } from "./sign.ts";
import { installBodyCache } from "./body-cache.ts";
import { PRE_JS } from "./pre-js.ts";
import { matchesScript, signManifest, signScript } from "./sign-script.ts";
import { registerTemplateRoutes } from "./routes/templates.ts";
import { createTemplateRegistry } from "./templates/registry.ts";
import { createSessions, createSettingsSessionStore, tokenFrom } from "./session.ts";
import { createLoginChallenges } from "./login-challenge.ts";
import { body, fail, installErrorHandler, installRequestId, ok } from "./reply.ts";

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
 *   · /api/*        控制台接口，Authorization 里的会话票据鉴权
 *   · <PANEL_PATH>/ 控制台静态产物，**所有模板共用这一个地址**
 *   · 其余          core 的数据面与契约端点
 */
export interface AppOptions {
  /** 大 prompt 是常态，默认 64MB */
  bodyLimit?: number;
}

export function createApp(runtime: GatewayRuntime, opts: AppOptions = {}): FastifyInstance {
  const cfg = runtime.cfg;
  /** 控制台挂载路径，默认 /panel，可由 PANEL_PATH 改 */
  const panel = cfg.panelPath;
  /** 带尾斜杠的形式；hash 路由的 base 就是它 */
  const panelBase = panel + "/";
  /** 控制台 API 跟着面板路径走：<PANEL_PATH>/api —— 面板藏起来时 API 也一起藏 */
  const apiBase = panelBase + "api";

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
   * 必须先把内置的全部摘掉。实测见 apps/api/spike.ts。
   */
  app.removeAllContentTypeParsers();
  app.addContentTypeParser("*", (_req, payload, done) => {
    done(null, payload);
  });

  /* 管理接口的 body 先缓存一份，签名要用（见 body-cache.ts） */
  installBodyCache(app, apiBase);

  /* 每个请求一个 rid，响应头 x-request-id 与响应体里的 rid 一致 */
  installRequestId(app);
  installErrorHandler(app);

  const sessions = createSessions(cfg.secret, createSettingsSessionStore(runtime.ctx.settings));
  /* 登录握手凭证（CSRF + 一次性 challenge）放内存：重启即清，最久 120 秒 */
  const loginChallenges = createLoginChallenges();
  /* 签名模式来自 Config（SIGN_MODE）：off / warn / on */
  const signMode = runtime.ctx.cfg.signMode;
  const signGuard = createSignGuard(signMode);

  /*
   * ===== 控制台鉴权 =====
   * 一条钩子覆盖整个 <PANEL_PATH>/api/*。票据从 Authorization: Bearer 读（兼容 x-cg-token），
   * **不碰 Cookie** —— 面板大多跑在 http 上，Secure Cookie 发不出去，
   * 反代改写 Host/Path 也容易把作用域配错。
   *
   * 控制台 API 的路径跟着面板走：面板是 /x9k2m/，API 就是 /x9k2m/api/…。
   * 根上的 /api/hello 与 /oauth/token 是 Claude Code 契约端点，不归这条钩子管。
   */
  app.addHook("onRequest", async (req: FastifyRequest, reply: FastifyReply) => {
    const url = (req.raw.url ?? "").split("?")[0] ?? "";

    /* 面板静态页也带安全头：不许别的站 iframe 套面板，不向第三方泄露地址 */
    if (url === panel || url.startsWith(panelBase)) harden(reply);
    if (!url.startsWith(apiBase + "/")) return;
    harden(reply);

    /* 跨站请求直接拒：浏览器会带 Origin / Sec-Fetch-Site，对不上就是 CSRF 探针 */
    if (!sameOrigin(req, cfg.publicUrl)) {
      await fail(req, reply, "BAD_ORIGIN", 403);
      return;
    }

    /*
     * 三个免鉴权的登录入口（必须带 method）：
     *   · POST <base>/session           登录（要 CSRF + 一次性 challenge，见 routes/session.ts）
     *   · GET  <base>/session/challenge 拿登录握手凭证
     *   · POST <base>/session/refresh   静默续期（access 已过期才来换，它自己就是唯一凭证）
     * GET /session 与 DELETE /session 不再豁免 —— 登出必须带有效票据，
     * 否则任何人一个 DELETE 就能把所有人的会话踢掉。
     */
    const isLogin = req.method === "POST" && url === apiBase + "/session";
    const isChallenge = req.method === "GET" && url === apiBase + "/session/challenge";
    const isRefresh = req.method === "POST" && url === apiBase + "/session/refresh";
    if (isLogin || isChallenge || isRefresh) return;

    if (!sessions.verify(req)) {
      await fail(req, reply, "UNAUTHORIZED", 401);
      return;
    }

    /*
     * 第二道闸：请求签名。票据被偷走后无法直接重放 —— 每个请求都要当场算一个
     * HMAC + 一次性 nonce（见 sign.ts）。签名脚本从 <base>/preSign/… 下发。
     */

    /*
     * 快到期就顺手换一张（滑动续期），新票据放在响应头里。
     * 前端拦截器看到 x-cg-renew-token 就替换本地那份，用户感觉不到。
     */
    if (sessions.shouldRenew(req)) {
      const issued = sessions.issue();
      reply.header("x-cg-renew-token", issued.token);
      reply.header("x-cg-renew-expires", String(issued.expiresAt));
    }
  });

  /*
   * 签名校验放在 preValidation：preParsing 已经把 <base>/* 的 body 缓存在 req.rawBody，
   * 这时才算得出 bodyHash。放在 onRequest 的话 body 还没到，签名永远对不上 ——
   * 这就是「带 body 的 POST 一律 BAD_SIGNATURE」的根因。
   */
  app.addHook("preValidation", async (req: FastifyRequest, reply: FastifyReply) => {
    const url = (req.raw.url ?? "").split("?")[0] ?? "";
    if (!url.startsWith(apiBase + "/")) return;
    const isLogin = req.method === "POST" && url === apiBase + "/session";
    const isChallenge = req.method === "GET" && url === apiBase + "/session/challenge";
    const isRefresh = req.method === "POST" && url === apiBase + "/session/refresh";
    if (isLogin || isChallenge || isRefresh) return;
    /* preSign 是「签名的来源」，当然不能要求它先有签名 */
    if (url.startsWith(apiBase + "/preSign/")) return;
    const raw = (req as FastifyRequest & { rawBody?: Buffer }).rawBody ?? Buffer.alloc(0);
    /* 校验失败时 check 已经把 401 写进 reply，这里必须把 reply 返回去才不会继续跑处理器 */
    if (!signGuard.check(req, reply, tokenFrom(req), raw)) return reply;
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
    /* /admin/api 是 core 的 action 门面（x-admin-token / ?key= 直连）。
       公网暴露时它是个绕过登录握手的后门入口 —— 默认不挂到 HTTP 面上；
       本地调试要临时开就设 ADMIN_API=on。 */
    if (r.path === "/admin/api" && !cfg.adminApiEnabled) continue;
    app.route({ method: r.method as "GET", url: r.path, handler: bridge });
  }
  for (const r of runtime.routes.api) {
    app.route({ method: r.method as "POST", url: r.path, handler: bridge });
  }

  /*
   * 未知路由。
   * /api/* 与 /v1/* 是「有契约的面」，回统一的 JSON 信封，客户端能读懂；
   * 其它一律 404 且**不带 body** —— 没这条路就是没这条路，别回 Fastify 默认那段
   * {"message":"Route GET:/xx not found","error":"Not Found","statusCode":404}，
   * 那等于告诉扫描器「你猜对了框架」。
   */
  app.setNotFoundHandler((req: FastifyRequest, reply: FastifyReply) => {
    const path = (req.raw.url ?? "").split("?")[0] ?? "";
    const isApi = path.startsWith(apiBase + "/") || path === apiBase;
    const isV1 = path.startsWith("/v1/") || path === "/v1";
    if (!isApi && !isV1) return reply.code(404).send();
    void reply.code(404).send(body(req, "NOT_FOUND", null, isApi ? "接口不存在" : "路径不存在"));
  });

  /* ===== 控制台接口 ===== */
  /* pre.js：固定地址，前端只认它；它自己再去拿真正的签名脚本 */
  app.get(panelBase + "_web/pre.js", async (_req, reply) => {
    reply.header("content-type", "application/javascript; charset=utf-8");
    reply.header("cache-control", "public, max-age=60");
    return PRE_JS;
  });

  /* 清单：告诉 pre.js 当前脚本在哪 */
  app.get(apiBase + "/preSign/manifest.json", async (_req, reply) => {
    reply.header("cache-control", "no-store");
    return signManifest(apiBase);
  });

  /*
   * 签名脚本本体：地址里带构建时间戳与内容 hash。
   * hash 对不上就是过期产物（算法改过），直接 404 —— 旧地址不可能被悄悄复用。
   * 因为地址本身就标识内容，可以放心让中间层长期缓存。
   */
  app.get(apiBase + "/preSign/:ts/:file", async (req: FastifyRequest<{ Params: { ts: string; file: string } }>, reply) => {
    const file = req.params.file;
    if (!file.endsWith(".js")) return reply.code(404).send({ code: "NOT_FOUND", data: null, msg: "没有这个文件", time: Date.now(), rid: "-" });
    const hash = file.slice(0, -3);
    if (!matchesScript(req.params.ts, hash)) {
      /* 过期产物：明确告诉前端「刷新面板」，而不是让它在浏览器里报怪错 */
      reply.header("cache-control", "no-store");
      reply.header("content-type", "application/javascript; charset=utf-8");
      return reply.code(404).send("throw new Error(" + JSON.stringify("签名脚本已更新，请刷新面板") + ");");
    }
    reply.header("cache-control", "public, max-age=86400, immutable");
    reply.header("content-type", "application/javascript; charset=utf-8");
    return signScript().code;
  });

  registerSessionRoutes(app, runtime, sessions, VERSION, apiBase, loginChallenges);
  registerAdminRoutes(app, runtime, apiBase);
  registerUpdateRoutes(app, runtime, apiBase);

  /* ===== 模板系统 ===== */
  const builtinDir = process.env.WEB_DIST
    ? process.env.WEB_DIST
    : fileURLToPath(new URL("../../web/dist/", import.meta.url));
  const userTemplatesDir = path.join(cfg.dataDir, "templates");

  const registry = createTemplateRegistry({
    builtinDir,
    userDir: userTemplatesDir,
    settings: runtime.ctx.settings
  });
  registry.userDir();

  registerTemplateRoutes(app, runtime, registry, apiBase);

  /*
   * 只为了拿到 reply.sendFile（它处理 content-type / etag / Range）。
   * 真正的路由由下面那条 /<前缀>/* 自己接管 —— 挂载目录随当前启用模板变化，
   * 而 @fastify/static 的 root 是注册时固定的，所以不能让它来选目录。
   */
  void app.register(fastifyStatic, {
    root: builtinDir,
    prefix: "/__sendfile__/",
    wildcard: false,
    index: false
  });

  if (!fs.existsSync(path.join(builtinDir, "index.html"))) {
    runtime.log.warn("内置控制台产物不存在（" + builtinDir + "）：先跑 npm run build");
  }

  /**
   * 控制台静态资源。
   *
   * 所有模板共用 <前缀>/ 这一个地址：当前用哪个由后端设置决定，
   * URL 里没有模板 id —— 换模板不用改书签，也不把目录结构露出去。
   * 产物用相对资源路径 + hash 路由，所以同一份包放哪都跑得起来。
   */
  app.route({
    method: ["GET", "HEAD"],
    url: panel + "/*",
    handler: async (req: FastifyRequest, reply: FastifyReply) => {
      const entry = registry.activeEntry();
      const raw = String((req.params as Record<string, string | undefined>)["*"] ?? "");
      const rel = safeRelative(raw);
      if (rel === null) return fail(req, reply, "NOT_FOUND", 404);

      const target = rel === "" ? "index.html" : rel;
      const root = path.resolve(entry.dir);
      const abs = path.resolve(root, target);
      /* 目录穿越：解析后必须还在模板目录里 */
      if (abs !== root && !abs.startsWith(root + path.sep)) {
        return fail(req, reply, "NOT_FOUND", 404);
      }
      if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
        return fail(req, reply, "NOT_FOUND", 404);
      }

      /* index.html 绝不能被缓存，否则换了模板用户还看到旧的 */
      reply.header("cache-control", target === "index.html" ? "no-store" : "public, max-age=31536000, immutable");
      return reply.sendFile(target, root, { cacheControl: false });
    }
  });

  /* 不带尾斜杠 → 补上。浏览器在 302 里会保留 # 后面的部分，
     所以手敲 /panel#/index 也会落到 /panel/#/index */
  app.get(panel, (req: FastifyRequest, reply: FastifyReply) => reply.redirect(panelBase, 302));

  /* 根路径：默认跳到控制台；把面板路径改隐蔽了就该关掉这个跳转 */
  if (cfg.panelRootRedirect) {
    app.get("/", (_req: FastifyRequest, reply: FastifyReply) => reply.redirect(panelBase, 302));
  } else {
    /* 没有面板跳转时，/ 就是一条不存在的路径：404，不带 body */
    app.get("/", (_req: FastifyRequest, reply: FastifyReply) => reply.code(404).send());
  }
  app.get("/favicon.ico", (_req: FastifyRequest, reply: FastifyReply) => reply.code(204).send());

  /* 控制台模板自述：前端启动时问一句「我该长什么样」用的就是这个 */
  app.get(apiBase + "/panel/info", async (req: FastifyRequest) => {
    const entry = registry.activeEntry();
    return ok(req, {
      base: panelBase,
      template: { id: entry.id, name: entry.name, version: entry.version, builtin: entry.builtin },
      version: VERSION
    });
  });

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
    " · 当前模板 " + registry.activeId() +
    "（共 " + registry.list().length + " 个，用户模板 " + userTemplatesDir + "）"
  );

  return app;
}

/**
 * 控制台响应统一带的安全头。
 *   · nosniff —— 别把 JSON 当脚本猜类型
 *   · X-Frame-Options / CSP frame-ancestors —— 面板不许被别的站 iframe（点击劫持）
 *   · no-referrer —— 地址栏里的面板路径不外泄给第三方
 */
function harden(reply: FastifyReply): void {
  reply.header("x-content-type-options", "nosniff");
  reply.header("x-frame-options", "DENY");
  reply.header("referrer-policy", "no-referrer");
  reply.header("content-security-policy", "frame-ancestors 'none'");
}

/**
 * 同源检查：跨站页面发来的浏览器请求一律拒。
 *   · Origin 有值 → 必须与 Host 同主机（反代场景 Host 一般是原 Host）
 *   · Sec-Fetch-Site → 只允许 same-origin / none（地址栏直接打开）
 * curl / 脚本不发这两个头 → 放行（它们本来也过不了 CSRF 那一关）
 */
function sameOrigin(req: FastifyRequest, publicUrl = ""): boolean {
  const origin = req.headers.origin;
  if (typeof origin === "string" && origin) {
    let host = "";
    try {
      host = new URL(origin).host;
    } catch {
      return false;
    }
    /* 允许的主机：Host、反代改写前的 X-Forwarded-Host、以及显式配的 PUBLIC_URL */
    const allow = new Set<string>();
    const add = (h: unknown): void => {
      if (typeof h !== "string" || !h) return;
      const first = h.split(",")[0]!.trim().toLowerCase();
      if (first) allow.add(first);
    };
    add(req.headers.host);
    add(req.headers["x-forwarded-host"]);
    if (publicUrl) {
      try {
        add(new URL(publicUrl).host);
      } catch {
        /* PUBLIC_URL 写坏了不影响这里 */
      }
    }
    if (!allow.has(host.toLowerCase())) return false;
  }
  const sfs = req.headers["sec-fetch-site"];
  if (typeof sfs === "string" && sfs && sfs !== "same-origin" && sfs !== "none") return false;
  return true;
}

/**
 * URL 里 * 那一段归一化。
 * 返回 null 表示这个路径不许访问（穿越、控制字符）。
 */
function safeRelative(raw: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return null;
  }
  const clean = decoded.replace(/^\/+/, "");
  if (clean.includes("\u0000")) return null;
  const segs = clean.split("/");
  for (const s of segs) {
    if (s === "..") return null;
  }
  return clean;
}
