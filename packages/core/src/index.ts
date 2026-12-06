#!/usr/bin/env node
import { createGateway } from "./server.ts";
import { L } from "#core/i18n/log";
import { effectiveTransport } from "./upstream.ts";
import { isBun } from "./net/fetch.ts";
import { createEgressGuard } from "./net/egress-guard.ts";
import { printLoginKey } from "./boot-banner.ts";

const gw = createGateway(process.env);

/**
 * 出口自检要在开始监听之前跑：如果代理根本没生效，与其让它带着错误的出口去连
 * Anthropic（那才是真正会招风控的），不如直接不起。
 * 默认 block，IP_CHECK=warn 只警告，IP_CHECK=off 跳过。
 */
async function boot(): Promise<void> {
  /*
   * 出口守卫：启动先查一次（判定 fatal 且 IP_CHECK=block 就不起），然后后台每 5 分钟复查。
   * 复查的意义在于「跑起来之后代理才挂」——启动时查过不代表十分钟后还正常。
   */
  if (gw.cfg.ipCheckMode !== "off") {
    const guard = createEgressGuard(gw.cfg, gw.log);
    const chk = await guard.refresh();
    if (chk.verdict === "fatal") {
      const msg = "出口异常 —— " + chk.summary + "（IP_CHECK=" + gw.cfg.ipCheckMode + "）";
      if (gw.cfg.ipCheckMode === "block") {
        gw.log.error(msg);
        gw.log.error("修好代理再启动，或用 IP_CHECK=off 显式跳过这项检查");
        process.exit(1);
      }
      gw.log.warn(msg);
    }
    guard.start();
  }
  const addr = await gw.listen();
  /* 令牌巡检放在监听之后 —— 它要出网换 token，出口自检已经通过了 */
  gw.tokenRefresh.start();
  gw.usageLoop.start();
  {
    gw.log.info("claude-gateway listening on " + addr.address + ":" + addr.port);
    gw.log.info(
      "guard=" + gw.cfg.guardMode +
      " injectMissing=" + gw.cfg.injectMissing +
      " transport=" + effectiveTransport(gw.cfg) +
    (gw.cfg.transport === "auto" && effectiveTransport(gw.cfg) === "https" && (isBun() ? !!gw.cfg.proxy : true)
      ? " (auto：非 Bun 或有代理，拿不到完全一致的 JA3；要 JA3 就 Bun 直连)"
      : "") +
      " runtime=" + (typeof (globalThis as { Bun?: unknown }).Bun !== "undefined" ? "bun" : "node") +
      " upstream=" + gw.cfg.upstreamBase +
      " maxSockets=" + gw.cfg.upstreamMaxSockets
    );
    gw.log.info(
      "pool=" + gw.accounts.list().length + " accounts, " + gw.keys.list().length + " api keys, stego=" + gw.cfg.stegoMode
    );
    gw.log.info(
      "tokenRefresh=" + (gw.cfg.tokenAutoRefresh ? "on" : "off") +
      " interval=" + gw.cfg.tokenRefreshIntervalSec + "s" +
      " lead=" + gw.cfg.tokenRefreshLeadSec + "s"
    );
    gw.log.info(
      "usageRefresh=" + (gw.cfg.usageAutoRefresh ? "on" : "off") +
      " interval=" + gw.cfg.usageRefreshIntervalSec + "s"
    );
    /* 登录密钥只在首次派发时打印这一次，之后每次启动都不再打。
       忘了就去面板「设置」里重置，或删 data/admin.json 重新派发 */
    if (gw.adminKey.announce) printLoginKey(gw.adminKey.announce, gw.cfg.port, gw.adminKey.info());
    gw.log.info(L("panel.loginHint"));
    for (const w of gw.warnings) gw.log.warn(w);
    if (!gw.accounts.list().length) {
      gw.log.warn("号池为空：打开面板添加账号，或访问 /login 走 OAuth 授权");
    }
  }
}

boot().catch((e: unknown) => {
  gw.log.error("启动失败: " + (e instanceof Error && e.stack ? e.stack : String(e)));
  process.exit(1);
});

let shuttingDown = false;
function shutdown(sig: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  gw.log.info("received " + sig + ", shutting down");
  gw.close().then(() => process.exit(0));
  setTimeout(() => process.exit(0), gw.cfg.shutdownGraceMs + 1000).unref();
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("unhandledRejection", (e: unknown) => {
  gw.log.error("unhandledRejection: " + (e instanceof Error && e.stack ? e.stack : String(e)));
});
process.on("uncaughtException", (e: Error) => {
  gw.log.error("uncaughtException: " + (e.stack ?? e.message));
});
