#!/usr/bin/env node
/**
 * 认证风控（auth-guard）单测。
 *
 * 规则本身是纯内存状态机，用假时钟把「窗口」「封禁到期」「翻倍」「熔断」都钉死。
 * 这里不碰 HTTP —— 接线部分在 auth-guard-e2e.test.ts。
 */
import { createAuthGuard, type AuthGuardConfig } from "#core/security/auth-guard";

let pass = 0;
let fail = 0;
function ok(name: string, cond: boolean, extra = ""): void {
  if (cond) {
    pass++;
    console.log("  PASS " + name);
  } else {
    fail++;
    console.log("  FAIL " + name + (extra ? " :: " + extra : ""));
  }
}
function eq(name: string, actual: unknown, expected: unknown): void {
  ok(name, actual === expected, "expected=" + JSON.stringify(expected) + " actual=" + JSON.stringify(actual));
}

let now = 1_700_000_000_000;
const clock = (): number => now;

const BASE: AuthGuardConfig = {
  enabled: true,
  maxFails: 3,
  windowSec: 60,
  blockSec: 30,
  maxBlockSec: 300,
  globalFails: 0,
  globalWindowSec: 60,
  globalBlockSec: 10
};
const mk = (over: Partial<AuthGuardConfig> = {}) =>
  createAuthGuard(() => ({ ...BASE, ...over }), clock);

console.log("=== A. 阈值：第三次失败才封 ===");
{
  now = 1_700_000_000_000;
  const g = mk();
  const a = g.fail("1.1.1.1");
  eq("第 1 次失败不封", a.blocked, false);
  eq("第 1 次失败计数=1", a.failures, 1);
  const b = g.fail("1.1.1.1");
  eq("第 2 次失败不封", b.blocked, false);
  eq("第 2 次失败计数=2", b.failures, 2);
  const c = g.fail("1.1.1.1");
  eq("第 3 次失败 → 封", c.blocked, true);
  eq("封禁时长 = blockSec", c.retryAfterSec, 30);
  eq("scope = ip", c.scope, "ip");

  eq("check 说它被封了", g.check("1.1.1.1").blocked, true);
  eq("另一个 IP 不受影响", g.check("2.2.2.2").blocked, false);
}

console.log("=== B. 封禁到期 ===");
{
  now = 1_700_000_000_000;
  const g = mk();
  g.fail("1.1.1.1");
  g.fail("1.1.1.1");
  g.fail("1.1.1.1");
  now += 29_000;
  eq("29 秒时还在封", g.check("1.1.1.1").blocked, true);
  ok("retryAfter 是剩余秒数", g.check("1.1.1.1").retryAfterSec <= 1, String(g.check("1.1.1.1").retryAfterSec));
  now += 2_000;
  eq("到期后自动解封", g.check("1.1.1.1").blocked, false);
  eq("解封后失败窗口是空的（重新数）", g.fail("1.1.1.1").failures, 1);
}

console.log("=== C. 再犯翻倍，直到上限 ===");
{
  now = 1_700_000_000_000;
  const g = mk({ maxBlockSec: 100 });
  const hit = (): number => {
    g.fail("9.9.9.9");
    g.fail("9.9.9.9");
    const r = g.fail("9.9.9.9");
    return r.retryAfterSec;
  };
  eq("第一次 30 秒", hit(), 30);
  now += 30_000 + 1;
  eq("第二次 60 秒", hit(), 60);
  now += 60_000 + 1;
  eq("第三次 100 秒（封顶）", hit(), 100);
  now += 100_000 + 1;
  eq("第四次仍是 100 秒（封顶）", hit(), 100);
}

console.log("=== D. 安静 24 小时后档位清零 ===");
{
  now = 1_700_000_000_000;
  const g = mk();
  g.fail("5.5.5.5");
  g.fail("5.5.5.5");
  eq("首次触发 30 秒", g.fail("5.5.5.5").retryAfterSec, 30);
  now += 24 * 3600_000 + 1000;
  g.fail("5.5.5.5");
  g.fail("5.5.5.5");
  eq("隔了 24h 再犯 → 重新 30 秒", g.fail("5.5.5.5").retryAfterSec, 30);
}

console.log("=== E. 窗口滑出 ===");
{
  now = 1_700_000_000_000;
  const g = mk();
  g.fail("3.3.3.3");
  g.fail("3.3.3.3");
  now += 61_000;
  const r = g.fail("3.3.3.3");
  eq("窗口过期后旧失败不算数", r.failures, 1);
  eq("不封", r.blocked, false);
}

console.log("=== F. 成功一次就清空失败窗口 ===");
{
  now = 1_700_000_000_000;
  const g = mk();
  g.fail("4.4.4.4");
  g.fail("4.4.4.4");
  g.succeed("4.4.4.4");
  eq("成功清零后重新计数", g.fail("4.4.4.4").failures, 1);
  eq("再失败一次到 2，还没封", g.fail("4.4.4.4").blocked, false);
  eq("第三次才封", g.fail("4.4.4.4").blocked, true);
}

console.log("=== G. 手动解封 ===");
{
  now = 1_700_000_000_000;
  const g = mk();
  g.fail("6.6.6.6");
  g.fail("6.6.6.6");
  g.fail("6.6.6.6");
  eq("解封前 check=true", g.check("6.6.6.6").blocked, true);
  eq("unblock 返回 true（之前确实封着）", g.unblock("6.6.6.6"), true);
  eq("解封后 check=false", g.check("6.6.6.6").blocked, false);
  eq("再解封一次返回 false", g.unblock("6.6.6.6"), false);
  eq("解封后重新计数", g.fail("6.6.6.6").failures, 1);
}

console.log("=== H. 全站熔断 ===");
{
  now = 1_700_000_000_000;
  const g = mk({ globalFails: 4, globalBlockSec: 10 });
  for (let i = 0; i < 3; i++) eq("前 3 个 IP 不触发熔断", g.fail("10.0.0." + i).blocked, false);
  const hit = g.fail("10.0.0.3");
  eq("第 4 个失败 → 全站熔断", hit.blocked, true);
  eq("scope=global", hit.scope, "global");
  eq("熔断时长 = globalBlockSec", hit.retryAfterSec, 10);
  eq("任意 IP 都被拦", g.check("10.0.0.99").blocked, true);
  eq("任意 IP 的 scope 是 global", g.check("10.0.0.99").scope, "global");
  now += 10_000 + 1;
  eq("熔断到期后放行", g.check("10.0.0.99").blocked, false);
  eq("单个 IP 的封禁状态没被熔断影响", g.check("10.0.0.0").blocked, false);
}

console.log("=== I. 关掉开关就完全退回旧行为 ===");
{
  now = 1_700_000_000_000;
  const g = mk({ enabled: false });
  for (let i = 0; i < 10; i++) eq("关闭时第 " + (i + 1) + " 次失败也不封", g.fail("7.7.7.7").blocked, false);
  eq("check 永远放行", g.check("7.7.7.7").blocked, false);
}

console.log("=== J. snapshot ===");
{
  now = 1_700_000_000_000;
  const g = mk();
  g.fail("8.8.8.8");
  g.fail("8.8.8.8");
  g.fail("8.8.8.8");
  g.check("8.8.8.8");
  g.check("8.8.8.8");
  const s = g.snapshot();
  eq("blocked 列出被封 IP", s.blocked.length, 1);
  eq("blocked[0].ip", s.blocked[0]?.ip, "8.8.8.8");
  eq("blocked[0].failures=3", s.blocked[0]?.failures, 3);
  eq("blocked[0].strikes=1", s.blocked[0]?.strikes, 1);
  eq("blockedHits 累计了两次 check", s.blockedHits, 2);
  eq("blockedTotal 记了一次封禁", s.blockedTotal, 1);
  eq("enabled 反映配置", s.enabled, true);
  eq("config 原样带出", s.config.maxFails, 3);

  g.clear();
  const s2 = g.snapshot();
  eq("clear 后没有封禁", s2.blocked.length, 0);
  eq("clear 后 check 放行", g.check("8.8.8.8").blocked, false);
}

console.log("\nPASS " + pass + "   FAIL " + fail);
process.exitCode = fail === 0 ? 0 : 1;
