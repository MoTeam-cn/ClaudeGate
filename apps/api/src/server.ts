#!/usr/bin/env node
/**
 * 网关入口（Fastify 版）。
 *
 * 与 packages/core/src/index.ts 的差别只有一处：server 归 Fastify 所有。
 * 业务对象全部来自 createRuntime()，路由在 createApp() 里注册。
 *
 * 启动顺序刻意保留原样：出口自检 → 监听 → 启令牌巡检 → 打横幅。
 * 出口自检必须在监听之前 —— 代理没生效的话，与其带着错误出口去连 Anthropic，
 * 不如直接不起。
 */
import { createRuntime } from "@claudegate/core/src/server.ts";
import { L } from "@claudegate/core/src/i18n/log.ts";
import { printLoginKey } from "@claudegate/core/src/boot-banner.ts";
import { effectiveTransport } from "@claudegate/core/src/upstream.ts";
import { isBun } from "@claudegate/core/src/net/fetch.ts";
import { checkEgress } from "@claudegate/core/src/net/ipcheck.ts";

import { createApp } from "./app.ts";

const runtime = createRuntime(process.env);
const app = createApp(runtime);

async function boot(): Promise<void> {
  const cfg = runtime.cfg;

  if (cfg.ipCheckMode !== "off") {
    const chk = await checkEgress(cfg, 8000);
    if (chk.conclusive && chk.proxyIgnored) {
      const msg = "出口自检失败 —— " + chk.summary + "（IP_CHECK=" + cfg.ipCheckMode + "）";
      if (cfg.ipCheckMode === "block") {
        runtime.log.error(msg);
        runtime.log.error("修好代理再启动，或用 IP_CHECK=off 显式跳过这项检查");
        process.exit(1);
      }
      runtime.log.warn(msg);
    } else {
      runtime.log.info("出口自检：" + chk.summary);
    }
  }

  await app.listen({ port: cfg.port, host: cfg.host });
  /* 令牌巡检放在监听之后 —— 它要出网换 token，出口自检已经通过了 */
  runtime.tokenRefresh.start();

  runtime.log.info("claude-gateway listening on " + cfg.host + ":" + cfg.port);
  runtime.log.info(
    "guard=" + cfg.guardMode +
    " injectMissing=" + cfg.injectMissing +
    " transport=" + effectiveTransport(cfg) +
    (cfg.transport === "auto" && effectiveTransport(cfg) === "https" && (isBun() ? !!cfg.proxy : true)
      ? " (auto：非 Bun 或有代理，拿不到完全一致的 JA3；要 JA3 就 Bun 直连)"
      : "") +
    " runtime=" + (typeof (globalThis as { Bun?: unknown }).Bun !== "undefined" ? "bun" : "node") +
    " upstream=" + cfg.upstreamBase +
    " maxSockets=" + cfg.upstreamMaxSockets +
    " framework=fastify"
  );
  runtime.log.info(
    "pool=" + runtime.accounts.list().length + " accounts, " +
    runtime.keys.list().length + " api keys, stego=" + cfg.stegoMode
  );
  runtime.log.info(
    "tokenRefresh=" + (cfg.tokenAutoRefresh ? "on" : "off") +
    " interval=" + cfg.tokenRefreshIntervalSec + "s" +
    " lead=" + cfg.tokenRefreshLeadSec + "s"
  );

  /* 登录密钥只在首次派发时打印这一次，之后每次启动都不再打 */
  if (runtime.adminKey.announce) {
    printLoginKey(runtime.adminKey.announce, cfg.port, runtime.adminKey.info());
  }
  runtime.log.info(L("panel.loginHint"));
  for (const w of runtime.warnings) runtime.log.warn(w);
  if (!runtime.accounts.list().length) {
    runtime.log.warn("号池为空：打开面板添加账号，或访问 /login 走 OAuth 授权");
  }
}

boot().catch((e: unknown) => {
  runtime.log.error("启动失败: " + (e instanceof Error && e.stack ? e.stack : String(e)));
  process.exit(1);
});

let shuttingDown = false;
function shutdown(sig: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  runtime.log.info("received " + sig + ", shutting down");
  /* 先关 server（让在途请求收尾），再释放运行时资源 */
  app
    .close()
    .then(() => runtime.close())
    .then(() => process.exit(0))
    .catch(() => process.exit(0));
  setTimeout(() => process.exit(0), runtime.cfg.shutdownGraceMs + 1000).unref();
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("unhandledRejection", (e: unknown) => {
  runtime.log.error("unhandledRejection: " + (e instanceof Error && e.stack ? e.stack : String(e)));
});
process.on("uncaughtException", (e: Error) => {
  runtime.log.error("uncaughtException: " + (e.stack ?? e.message));
});
