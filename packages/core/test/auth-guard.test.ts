#!/usr/bin/env node
/**
 * 认证失败风控（auth-guard）单测。
 *
 * 1.25.1 的语义：风控只在「鉴权失败之后」介入 —— 它不提供 check()，
 * 也就不可能拦住有效 key。这里用假时钟把窗口、限速到期、翻倍、延迟钉死。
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
  delayMs: 100
};
const mk = (over: Partial<AuthGuardConfig> = {}) =>
  createAuthGuard(() => ({ ...BASE, ...over }), clock);

console.log("=== A. 阈值：第三次失败才限速 ===");
{
  now = 1_700_000_000_000;
  const g = mk();
  const a = g.fail("1.1.1.1");
  eq("第 1 次失败不拦", a.blocked, false);
  eq("第 1 次失败计数=1", a.failures, 1);
  const b = g.fail("1.1.1.1");
  eq("第 2 次失败不拦", b.blocked, false);
  eq("第 2 次失败计数=2", b.failures, 2);
  const c = g.fail("1.1.1.1");
  eq("第 3 次失败 → 限速", c.blocked, true);
  eq("justBlocked=true（踩线的那一次）", c.justBlocked, true);
  eq("限速时长 = blockSec", c.retryAfterSec, 30);
  eq("档位 strikes=1", c.strikes, 1);
  eq("延迟 = delayMs", c.delayMs, 100);
  eq("另一个 IP 不受影响", g.fail("2.2.2.2").blocked, false);
}

console.log("=== B. 限速期内：只拦失败请求，延迟翻倍 ===");
{
  now = 1_700_000_000_000;
  const g = mk();
  g.fail("1.1.1.1");
  g.fail("1.1.1.1");
  g.fail("1.1.1.1");
  now += 10_000;
  const x = g.fail("1.1.1.1");
  eq("限速期内再失败 → blocked", x.blocked, true);
  eq("justBlocked=false（不是新触发）", x.justBlocked, false);
  eq("retryAfter 是剩余秒数", x.retryAfterSec, 20);
  eq("延迟仍是档位 1 的 100ms", x.delayMs, 100);
  now += 20_000 + 1;
  eq("到期后自动恢复：再失败计数从 1 开始", g.fail("1.1.1.1").failures, 1);
  eq("到期后不拦", g.fail("1.1.1.1").blocked, false);
}

console.log("=== C. 再犯翻倍，直到上限 ===");
{
  now = 1_700_000_000_000;
  const g = mk({ maxBlockSec: 100 });
  const hit = (): { sec: number; delay: number } => {
    g.fail("9.9.9.9");
    g.fail("9.9.9.9");
    const r = g.fail("9.9.9.9");
    return { sec: r.retryAfterSec, delay: r.delayMs };
  };
  eq("第一次 30 秒 / 延迟 100", JSON.stringify(hit()), JSON.stringify({ sec: 30, delay: 100 }));
  now += 30_000 + 1;
  eq("第二次 60 秒 / 延迟 200", JSON.stringify(hit()), JSON.stringify({ sec: 60, delay: 200 }));
  now += 60_000 + 1;
  eq("第三次 100 秒（封顶）/ 延迟 400", JSON.stringify(hit()), JSON.stringify({ sec: 100, delay: 400 }));
  now += 100_000 + 1;
  eq("第四次仍 100 秒 / 延迟 800", JSON.stringify(hit()), JSON.stringify({ sec: 100, delay: 800 }));
  now += 100_000 + 1;
  eq("第五次延迟 1600", hit().delay, 1600);
  now += 100_000 + 1;
  eq("第六次延迟封顶 2000", hit().delay, 2000);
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
  eq("不拦", r.blocked, false);
}

console.log("=== F. 成功不清失败计数（共享 IP 下必须如此） ===");
{
  now = 1_700_000_000_000;
  const g = mk();
  g.fail("4.4.4.4");
  g.fail("4.4.4.4");
  /* 1.25.1 起没有 succeed()：同 IP 的正常成功请求不会帮攻击者把计数清零 */
  eq("第 3 次失败直接踩线", g.fail("4.4.4.4").blocked, true);
}

console.log("=== G. 手动解封 ===");
{
  now = 1_700_000_000_000;
  const g = mk();
  g.fail("6.6.6.6");
  g.fail("6.6.6.6");
  g.fail("6.6.6.6");
  eq("unblock 返回 true（之前确实在限速期）", g.unblock("6.6.6.6"), true);
  eq("解封后 fail 不再拦", g.fail("6.6.6.6").blocked, false);
  eq("解封后重新计数", g.fail("6.6.6.6").failures, 2);
  eq("再解封一次返回 false", g.unblock("6.6.6.6"), false);
  g.fail("6.6.6.6");
  g.fail("6.6.6.6");
  eq("解封也会清档位（下次仍是 30 秒）", g.fail("6.6.6.6").retryAfterSec, 30);
}

console.log("=== H. 关掉开关就完全退回旧行为 ===");
{
  now = 1_700_000_000_000;
  const g = mk({ enabled: false });
  for (let i = 0; i < 10; i++) eq("关闭时第 " + (i + 1) + " 次失败也不拦", g.fail("7.7.7.7").blocked, false);
}

console.log("=== I. 延迟为 0 时不延迟 ===");
{
  now = 1_700_000_000_000;
  const g = mk({ delayMs: 0 });
  g.fail("8.8.8.8");
  g.fail("8.8.8.8");
  const r = g.fail("8.8.8.8");
  eq("blocked 但 delayMs=0", r.blocked, true);
  eq("delayMs 为 0", r.delayMs, 0);
}

console.log("=== J. snapshot ===");
{
  now = 1_700_000_000_000;
  const g = mk();
  g.fail("8.8.8.8");
  g.fail("8.8.8.8");
  g.fail("8.8.8.8"); // 触发限速
  g.fail("8.8.8.8"); // 限速期内再失败
  const s = g.snapshot();
  eq("blocked 列出限速 IP", s.blocked.length, 1);
  eq("blocked[0].ip", s.blocked[0]?.ip, "8.8.8.8");
  eq("blocked[0].failures=3", s.blocked[0]?.failures, 3);
  eq("blocked[0].strikes=1", s.blocked[0]?.strikes, 1);
  eq("blockedHits 计了两次 429", s.blockedHits, 2);
  eq("blockedTotal 记了一次触发", s.blockedTotal, 1);
  eq("enabled 反映配置", s.enabled, true);
  eq("config 原样带出", s.config.delayMs, 100);

  g.clear();
  const s2 = g.snapshot();
  eq("clear 后没有限速", s2.blocked.length, 0);
  eq("clear 后失败重新计数", g.fail("8.8.8.8").failures, 1);
}

console.log("\nPASS " + pass + "   FAIL " + fail);
process.exitCode = fail === 0 ? 0 : 1;
