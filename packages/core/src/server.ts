import http from "node:http";

import { loadConfig, configWarnings, applyRuntimeSettings } from "#core/config";
import { L, setLogLocale } from "#core/i18n/log";
import { createLogger } from "#core/logger";
import { createStore } from "#core/store";
import { openDatabase } from "#core/store/db";
import { createAccountStore } from "#core/store/accounts";
import { createApiKeyStore } from "#core/store/apikeys";
import { createLogStore } from "#core/store/logs";
import { createSettingsStore } from "#core/store/settings";
import { createScheduler } from "#core/pool/scheduler";
import { createCredentialManager } from "#core/pool/credentials";
import { createTokenRefreshLoop } from "#core/pool/refresh-loop";
import { createUsageLoop } from "#core/pool/usage-loop";
import { createMetrics, warmMetrics, WARM_WINDOW_MS } from "#core/store/metrics";
import { createPricing } from "#core/pricing/index";
import { recordSamples, pruneSamples } from "#core/analytics/quota-insight";
import { createBackupLoop } from "#core/backup/index";
import type { BackupLoop } from "#core/backup/index";
import { createAlertStore } from "#core/alerts/store";
import { createAlertEngine } from "#core/alerts/engine";
import type { AlertEngine } from "#core/alerts/engine";
import { createEgressGuard } from "#core/net/egress-guard";
import type { Pricing } from "#core/pricing/index";
import type { Metrics } from "#core/store/metrics";
import type { UsageLoop } from "#core/pool/usage-loop";
import { createRefreshUsage } from "#core/admin/usage";
import { createModelCatalog } from "#core/model-catalog";
import { applyModelDisabled, applyModelLimits } from "#core/models";
import type { ModelCatalogHandle } from "#core/model-catalog";
import { createQuotaGuard } from "#core/middleware/quota";
import { createAuthGuard } from "#core/security/auth-guard";
import { createAgent, createHttpAgent } from "#core/upstream";
import { createDispatcher } from "#core/server/dispatch";
import { hello, isOpenaiPath } from "#core/server/helpers";
import { parseProxySpec, describeProxy } from "#core/net/proxy";
import { applyGuard } from "#core/guard";
import { authenticate, rejectUnauthorized, rejectGuard, rejectQuota } from "#core/middleware/auth";
import { sendJson } from "#core/http/respond";
import { setRequestMeta, setTracker } from "#core/http/context";
import { newRequestId } from "#core/ids";

import { createAdminRoutes } from "#core/routes/admin";
import { createAdminApi } from "#core/routes/admin-api";
import { createAdminKey } from "#core/admin-key";
import { loadEnvFile } from "#core/env-file";
import { resolveEnvFilePath } from "#core/config";
import { createAuthRoutes } from "#core/routes/auth";
import { createAnthropicRoutes } from "#core/routes/anthropic";
import { createOpenaiRoutes } from "#core/routes/openai";

import type {
  ApiRoute,
  AuthState,
  Config,
  GatewayContext,
  Logger,
  Protocol,
  PublicRoute,
  RequestMeta,
  RequestTracker,
  Store
} from "#core/types";
import type { AccountStore, AdminKeyHandle, ApiKeyStore, LogStore, SettingsStore, Scheduler, CredentialManager, QuotaGuard, Database } from "#core/types";
import type { TokenRefreshLoop } from "#core/pool/refresh-loop";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * 运行时：所有业务对象 + 一个 (req,res) 处理器，但**不持有 http.Server**。
 *
 * 为什么要在这一层切开：出站 TLS 必须是 BoringSSL（即跑在 Bun 上），而数据面
 * 需要 SSE 真流式 + 原样响应头，所以路由交给 Fastify、流式仍走原始 res。
 * 那就必须让 Fastify 拥有 server，core 不能再自己 http.createServer。
 */
export interface GatewayRuntime {
  /** 业务对象的总入口。面板处理器、插件都从它取东西 */
  readonly ctx: GatewayContext;
  readonly cfg: Config;
  readonly store: Store;
  readonly log: Logger;
  readonly db: Database;
  readonly accounts: AccountStore;
  readonly keys: ApiKeyStore;
  readonly logs: LogStore;
  readonly settings: SettingsStore;
  readonly scheduler: Scheduler;
  readonly credentials: CredentialManager;
  /** access_token 后台巡检。start() 由入口在监听成功后调用，库使用者也可自行控制 */
  readonly tokenRefresh: TokenRefreshLoop;
  readonly usageLoop: UsageLoop;
  readonly metrics: Metrics;
  readonly quota: QuotaGuard;
  readonly modelCatalog: ModelCatalogHandle;
  readonly pricing: Pricing;
  readonly alerts: AlertEngine;
  readonly backup: BackupLoop;
  readonly adminKey: AdminKeyHandle;
  readonly warnings: string[];
  readonly routes: { public: PublicRoute[]; api: ApiRoute[] };
  /** 全部路由的总入口。Fastify 把它挂在每条路由的 hijack 后面 */
  readonly handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>;
  /** 停定时器、关库。**不碰 server** —— server 归调用方管 */
  close(): Promise<void>;
}

/** 自己起 http.Server 的旧形状。测试与 packages/core/src/index.ts 用它 */
export interface Gateway extends GatewayRuntime {
  readonly server: http.Server;
  listen(port?: number, host?: string): Promise<AddressInfo>;
}

function buildRuntime(env: Record<string, string | undefined> = process.env): GatewayRuntime {
  /* 先读工作目录的 .env（真实环境变量优先，.env 只补空缺），再读配置。
     面板登录密钥的首次派发要写回这里，所以必须真的读它 —— 之前只有 .env.example，没有加载器 */
  const envFile = resolveEnvFilePath(env);
  const envLoaded = envFile ? loadEnvFile(envFile, env) : { path: "", exists: false, applied: 0, seen: 0 };

  const cfg = loadConfig(env);
  cfg.envFile = envFile;
  const store = createStore(cfg);

  const db = openDatabase(cfg.dataDir, cfg.sqliteSync);
  const accounts = createAccountStore(db);
  const keys = createApiKeyStore(db);
  const logs = createLogStore(db);
  const settings = createSettingsStore(db);

  /* 面板里保存过的策略在启动时优先于 .env */
  applyRuntimeSettings(cfg, settings.all());

  /* 日志语言：先设好，后面所有 log.* 才会用对语言 */
  setLogLocale(cfg.logLocale);

  const baseLog = createLogger(cfg.logLevel);
  const log: Logger = {
    level: baseLog.level,
    debug(msg, extra) {
      baseLog.debug(msg, extra);
      logs.runtime("debug", "app", msg, extra);
    },
    info(msg, extra) {
      baseLog.info(msg, extra);
      logs.runtime("info", "app", msg, extra);
    },
    warn(msg, extra) {
      baseLog.warn(msg, extra);
      logs.runtime("warn", "app", msg, extra);
    },
    error(msg, extra) {
      baseLog.error(msg, extra);
      logs.runtime("error", "app", msg, extra);
    }
  };

  /* 面板管理员密钥：首次启动自动派发，登录密钥单向派生自主密钥。
     明文只在首次派发时交给 index.ts 打印一次，这里不做任何输出 */
  const adminKey = createAdminKey({
    dataDir: cfg.dataDir,
    adminToken: cfg.adminToken,
    adminSecret: cfg.adminSecret,
    envFile: cfg.envFile,
    /* 用户显式指了 CG_ENV_FILE 就照写，不受「只在默认数据目录才创建 .env」那条守卫限制 */
    envFileExplicit: env.CG_ENV_FILE !== undefined && String(env.CG_ENV_FILE).trim() !== "",
    log
  });
  if (envLoaded.exists && envLoaded.applied > 0) {
    log.debug(L("boot.envLoaded", { path: envLoaded.path, n: envLoaded.applied }));
  }

  /* 老版本的单凭据文件自动迁移进号池，避免升级后凭空少一个号 */
  if (accounts.list().length === 0 && store.credential) {
    const c = store.credential;
    try {
      accounts.create({
        label: "从 credential.json 迁移",
        kind: c.kind === "apikey" ? "apikey" : "oauth",
        accessToken: c.access_token ?? null,
        refreshToken: c.refresh_token ?? null,
        apiKey: c.api_key ?? null,
        expiresAt: c.expires_at ?? null,
        scope: c.scope ?? null,
        clientId: c.client_id ?? null,
        mode: c.mode ?? null
      });
      log.info("migrated legacy credential.json into account pool");
    } catch (e) {
      log.warn("legacy credential migration failed: " + (e instanceof Error ? e.message : String(e)));
    }
  }

  /* 策略用 getter 注入：面板里改完立即生效，不用重建调度器 */
  const scheduler = createScheduler(
    accounts,
    log,
    () => ({ strategy: cfg.poolStrategy, stickyTtlMs: cfg.poolStickySec * 1000 }),
    /* 面板上钉住的会话要跨重启保留 */
    settings
  );
  const credentials = createCredentialManager(cfg, log, accounts);
  const tokenRefresh = createTokenRefreshLoop(cfg, log, accounts, credentials);
  const quota = createQuotaGuard(keys);
  /*
   * 认证风控：读的是 cfg 的 getter，面板里改阈值立刻生效。
   * 在 dispatch 之前建好 —— 请求热路径第一件事就是问它。
   */
  const authGuard = createAuthGuard(() => ({
    enabled: cfg.authGuard,
    maxFails: cfg.authGuardMaxFails,
    windowSec: cfg.authGuardWindowSec,
    blockSec: cfg.authGuardBlockSec,
    maxBlockSec: cfg.authGuardMaxBlockSec,
    globalFails: cfg.authGuardGlobalFails,
    globalWindowSec: cfg.authGuardGlobalWindowSec,
    globalBlockSec: cfg.authGuardGlobalBlockSec
  }));

  try {
    cfg.proxy = parseProxySpec(cfg.upstreamProxy);
  } catch (e) {
    /* 代理写错就直接拒绝启动，免得跑到线上才发现全都不通 */
    log.error(L("boot.proxyInvalid", { error: e instanceof Error ? e.message : String(e) }));
    throw e;
  }
  if (cfg.proxy) log.info(L("boot.proxyActive", { proxy: describeProxy(cfg.proxy) }));
  cfg.agent = createAgent(cfg);
  cfg.agentHttp = createHttpAgent(cfg);

  /* 必须在 cfg.proxy / cfg.agent 就绪之后建 —— 它自己要出网拉目录，
     早建一步就会绕过代理直连，正好踩中这个项目最想避免的坑 */
  const modelCatalog = createModelCatalog(cfg, log);
  const metrics = createMetrics();

  /*
   * 曲线与链路是内存态，但明细在库里 —— 重启后不回填的话，
   * 概览会显示「最近一小时没有任何请求」，看着像网关刚挂过。
   */
  const warmed = warmMetrics(metrics, db.raw, Date.now() - WARM_WINDOW_MS);
  if (warmed > 0) log.info(L("boot.metricsWarmed", { n: warmed }));

  const pricing = createPricing(cfg, settings);
  /*
   * 告警与出口守卫要互相看见（egress_fail 规则读守卫的最近结论），
   * 而守卫又要 ctx……所以先建守卫、再建 ctx、最后把 engine 塞回去。
   */
  const egress = cfg.ipCheckMode === "off" ? null : createEgressGuard(cfg, log);
  const alertStore = createAlertStore(db);
  const ctx: GatewayContext = {
    cfg, adminKey, log, store, db, accounts, keys, logs, settings, scheduler, credentials, tokenRefresh,
    usageLoop: null as unknown as UsageLoop, metrics, authGuard, quota, modelCatalog, pricing,
    alerts: null as unknown as AlertEngine,
    backup: createBackupLoop(cfg, db, settings, log),
    egress
  };

  /*
   * 全新库要喊出来：从旧版本升级时如果 volume 没挂对，表现就是「数据全没了」，
   * 而那时唯一的线索就是这一行日志 —— 必须让人一眼看到。
   */
  if (db.fresh) {
    log.warn(L("boot.freshDb", { file: db.file }));
    log.warn(L("boot.freshDbHint", { dir: cfg.dataDir }));
  } else {
    log.info(L("boot.dbOpened", { file: db.file }));
  }

  /* 自动迁移的结果要让人看见：加了几列、建了几个索引，出过什么告警 */
  {
    const m = db.migration();
    const changed = m.steps.filter((x) => x.action !== "create-index");
    if (changed.length) log.info(L("boot.schemaMigrated", { v: m.version, steps: changed.map((x) => x.action + ":" + x.detail).join(" | ") }));
    for (const w of m.steps.filter((x) => x.action === "warn")) log.warn(L("boot.schemaWarn", { detail: w.detail }));
  }

  const alerts = createAlertEngine(ctx, alertStore);
  ctx.alerts = alerts;
  const usageLoop = createUsageLoop(cfg, log, accounts, createRefreshUsage(ctx), (acc) => {
    /*
     * 额度采样：算「1% 额度值多少钱」必须有两次快照相减，而 Account.usage
     * 只保留最近一次。这里每查完一个号落一行，攒够样本才能折算。
     */
    try {
      /* 毫秒：要和 request_logs.ts 对齐，混用单位会让区间查询永远为空 */
      const at = Date.now();
      const rows: Array<{ accountId: string; ts: number; window: string; utilization: number | null; resetsAt: number | null }> = [];
      for (const [name, w] of Object.entries(acc.usage?.windows ?? {})) {
        if (typeof w.utilization !== "number") continue;
        rows.push({ accountId: acc.id, ts: at, window: name, utilization: w.utilization, resetsAt: w.resetsAt ?? null });
      }
      recordSamples(db, rows);
    } catch {
      /* 采样失败不影响额度刷新本身 */
    }
  });
  ctx.usageLoop = usageLoop;
  /* 隐藏清单：部署级 env + 面板里勾掉的，取并集 */
  applyModelDisabled(ctx);
  /* 上下文限制：env 的 MODEL_LIMITS 是底座，面板里配的同名项覆盖它 */
  applyModelLimits(ctx);

  const admin = createAdminRoutes(ctx);
  const adminApi = createAdminApi(ctx, admin.requireAdmin);
  const auth = createAuthRoutes(ctx);
  const anthropic = createAnthropicRoutes(ctx);
  const openai = createOpenaiRoutes(ctx);

  /**
   * 公开路由。
   *
   * core 只保留**必须先于框架、或框架给不了**的两类入口：
   *   1. Claude Code gateway 契约点名的 /oauth/token 与 /api/hello —— 删了客户端就接不上
   *   2. 管理接口的 action 门面 —— 内部与测试要能精确点到某个处理器
   *
   * 其余 HTTP 面全归 Fastify：/ 与 /favicon.ico 在 apps/api/src/app.ts，
   * /panel* 是模板静态产物，/api/* 是控制台 REST。
   *
   * 曾经有过、已经删掉的：/login、/callback、/login/manual（手写授权页，控制台里做了）、
   * /token（拿网关令牌，用发 API Key 代替）、/logout（号池模式下无意义）、
   * /healthz（Docker 健康检查改用契约端点 /api/hello）。
   */
  const publicRoutes: PublicRoute[] = [
    { method: "POST", path: "/oauth/token", handler: auth.oauthToken },
    { method: "HEAD", path: "/api/hello", handler: hello },
    { method: "GET", path: "/api/hello", handler: hello },
    { method: "GET", path: "/admin/api", handler: adminApi.handle },
    { method: "POST", path: "/admin/api", handler: adminApi.handle }
  ];

  /** 受保护路由：先过令牌，再按 Key 策略决定守卫 */
  const apiRoutes: ApiRoute[] = [
    { method: "POST", path: "/v1/messages", handler: anthropic.messages },
    { method: "POST", path: "/v1/messages/count_tokens", handler: anthropic.countTokens },
    { method: "POST", path: "/v1/chat/completions", handler: openai.chat },
    { method: "GET", path: "/v1/models", handler: openai.models }
  ];

  /* 路由表静态，装配期建索引，避免每请求线性扫描 */
  const publicIndex = new Map<string, PublicRoute>();
  for (const r of publicRoutes) publicIndex.set(r.method + " " + r.path, r);
  const apiIndex = new Map<string, ApiRoute>();
  for (const r of apiRoutes) apiIndex.set(r.method + " " + r.path, r);



  const dispatch = createDispatcher({ cfg, log, keys, logs, quota, scheduler, publicIndex, apiIndex, metrics, authGuard });

  /* 价目表：读缓存 + 起轮询。拉不到不阻塞启动，面板上会显示原因 */
  pricing.start();
  alerts.start();
  ctx.backup.start();
  /* 采样保留 90 天；每次启动清一次，量级远小于日志 */
  try {
    pruneSamples(db);
  } catch {
    /* 清理失败不影响启动 */
  }
  egress?.start();

  const handler = (req: IncomingMessage, res: ServerResponse): Promise<void> => dispatch(req, res);

  return {
    ctx,
    cfg,
    store,
    log,
    db,
    accounts,
    keys,
    logs,
    settings,
    scheduler,
    credentials,
    tokenRefresh,
    usageLoop,
    metrics,
    pricing,
    alerts,
    backup: ctx.backup,
    quota,
    modelCatalog,
    adminKey,
    warnings: configWarnings(cfg),
    routes: { public: publicRoutes, api: apiRoutes },
    handler,
    async close(): Promise<void> {
      scheduler.stop();
      tokenRefresh.stop();
      usageLoop.stop();
      pricing.stop();
      alerts.stop();
      ctx.backup.stop();
      egress?.stop();
      quota.stop();
      logs.close();
      db.close();
    }
  };
}

/** 不持有 http.Server 的运行时。Fastify（apps/api）用它 */
export function createRuntime(env: Record<string, string | undefined> = process.env): GatewayRuntime {
  return buildRuntime(env);
}

/**
 * 自己起 http.Server 的旧形状。
 * 保留它是为了让 163 个测试和 packages/core/src/index.ts 一行都不用改 ——
 * 但新代码应该用 createRuntime，把 server 的所有权交给框架。
 */
export function createGateway(env: Record<string, string | undefined> = process.env): Gateway {
  const rt = buildRuntime(env);

  const server = http.createServer((req, res) => {
    void rt.handler(req, res);
  });

  /* 长连接 + 大 prompt，但避免 fd 被无限占用 */
  server.headersTimeout = 0;
  server.requestTimeout = 0;
  server.keepAliveTimeout = 120000;
  server.maxRequestsPerSocket = 0;

  return {
    ...rt,
    server,

    listen(port?: number, host?: string): Promise<AddressInfo> {
      return new Promise((resolve) => {
        server.listen(
          port === undefined ? rt.cfg.port : port,
          host === undefined ? rt.cfg.host : host,
          () => resolve(server.address() as AddressInfo)
        );
      });
    },

    close(): Promise<void> {
      return new Promise((resolve) => {
        rt.scheduler.stop();
        rt.tokenRefresh.stop();
        rt.usageLoop.stop();
        rt.quota.stop();
        rt.logs.close();
        server.close(() => {
          rt.db.close();
          resolve();
        });
        const timer = setTimeout(() => {
          if (typeof server.closeAllConnections === "function") {
            try {
              server.closeAllConnections();
            } catch {
              /* 已关闭 */
            }
          }
        }, rt.cfg.shutdownGraceMs);
        timer.unref();
        if (typeof server.closeIdleConnections === "function") {
          try {
            server.closeIdleConnections();
          } catch {
            /* 忽略 */
          }
        }
      });
    }
  };
}
