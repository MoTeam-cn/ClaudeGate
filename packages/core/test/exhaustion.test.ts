#!/usr/bin/env node
/**
 * 额度耗尽判定：封到什么时候。
 * 运行：node test/exhaustion.test.ts
 *
 * 关键回归：7 天窗口打满、5 小时窗口才 22% 时，
 * 不能拿 5 小时的重置去封号（那样 3 小时后放出来立刻又撞墙）。
 */

import { detectExhaustion } from "#core/pool/exhaustion";
import type { RateLimitObservation, UsageSnapshot } from "#core/types";

let pass = 0;
let fail = 0;
const failures: string[] = [];

function ok(name: string, cond: boolean, detail?: string): void {
  if (cond) {
    pass++;
    console.log("  PASS  " + name);
  } else {
    fail++;
    const line = name + (detail ? " :: " + detail : "");
    failures.push(line);
    console.log("  FAIL  " + line);
  }
}
function eq(name: string, actual: unknown, expected: unknown): void {
  ok(name, actual === expected, "expected=" + JSON.stringify(expected) + " actual=" + JSON.stringify(actual));
}

const NOW = 1_796_000_000;
const H = 3600;
const FIVE_H_RESET = NOW + 3 * H;        /* 5 小时窗口还剩 3 小时 */
const SEVEN_D_RESET = NOW + 70 * H;      /* 7 天窗口还剩 2 天 22 小时 */

function rl(patch: Partial<RateLimitObservation>): RateLimitObservation {
  return {
    unifiedStatus: "rejected",
    fiveHourReset: FIVE_H_RESET,
    sevenDayReset: SEVEN_D_RESET,
    fiveHourUtilization: 22,
    sevenDayUtilization: 100,
    overageDisabledReason: null,
    representativeClaim: null,
    fiveHourStatus: null,
    sevenDayStatus: null,
    dimensions: {},
    ...patch
  };
}

console.log("=== 额度耗尽：封到哪个窗口的重置 ===");

/* 1) 7 天打满、5 小时没打满 —— 必须按 7 天封 */
{
  const v = detectExhaustion({
    status: 429,
    message: "usage limit reached",
    rateLimit: rl({}),
    nowSec: NOW
  });
  eq("7d 打满 / 5h 22%：封到 7 天窗口的重置", v.resetAt, SEVEN_D_RESET);
  ok("判定原因里写清是哪个窗口打满", /7 天窗口/.test(v.reason), v.reason);
}

/* 2) 5 小时打满、7 天没打满 —— 按 5 小时封 */
{
  const v = detectExhaustion({
    status: 429,
    message: "usage limit reached",
    rateLimit: rl({ fiveHourUtilization: 100, sevenDayUtilization: 40 }),
    nowSec: NOW
  });
  eq("5h 打满 / 7d 40%：封到 5 小时窗口的重置", v.resetAt, FIVE_H_RESET);
  ok("原因里写 5 小时窗口", /5 小时窗口/.test(v.reason), v.reason);
}

/* 3) 两个都打满 —— 取最晚的那个（真正的约束） */
{
  const v = detectExhaustion({
    status: 429,
    message: "usage limit reached",
    rateLimit: rl({ fiveHourUtilization: 100 }),
    nowSec: NOW
  });
  eq("两个都打满：取最晚的重置", v.resetAt, SEVEN_D_RESET);
}

/* 4) 读不到百分比 —— 退回到最早重置当试探点，并封顶 6 小时 */
{
  const v = detectExhaustion({
    status: 429,
    message: "usage limit reached",
    rateLimit: rl({ fiveHourUtilization: null, sevenDayUtilization: null }),
    nowSec: NOW
  });
  eq("认不出窗口：用最早的重置（5 小时）", v.resetAt, FIVE_H_RESET);
}

/* 5) 认不出窗口且重置时间很远 —— 封顶 6 小时，保持试探 */
{
  const v = detectExhaustion({
    status: 429,
    message: "usage limit reached",
    rateLimit: rl({
      fiveHourUtilization: null,
      sevenDayUtilization: null,
      fiveHourReset: NOW + 200 * H,
      sevenDayReset: NOW + 400 * H
    }),
    nowSec: NOW
  });
  eq("认不出窗口：封顶 6 小时", v.resetAt, NOW + 6 * H);
}

/* 5b) 百分比是 0-1 量纲时也要认出来（老用量接口就是这么给的） */
{
  const v = detectExhaustion({
    status: 429,
    message: "usage limit reached",
    rateLimit: rl({ fiveHourUtilization: 0.22, sevenDayUtilization: 1 }),
    nowSec: NOW
  });
  eq("0-1 量纲：7d=1 视为 100%，按 7 天封", v.resetAt, SEVEN_D_RESET);
  ok("0-1 量纲：原因里写 100%", /100%/.test(v.reason), v.reason);
}

/* 6) 不是额度问题就不能封号 */
{
  const v = detectExhaustion({ status: 429, message: "rate limit exceeded", rateLimit: rl({ unifiedStatus: null }), nowSec: NOW });
  eq("纯 429 不算额度耗尽", v.exhausted, false);
}

/* 7) billing_error 类型直接判耗尽 */
{
  const v = detectExhaustion({ status: 400, errorType: "billing_error", message: "x", rateLimit: null, nowSec: NOW });
  eq("billing_error 判为耗尽", v.exhausted, true);
  eq("没有限流头时按 5 小时兜底", v.resetAt, NOW + 5 * H);
}

/* ------------------------------------------------------------------
 * 8) 真机回归：429 的响应头**不带利用率**
 *
 * 现场：周额度（7d）满了，面板却写「额度耗尽 · 重置 5 小时」——
 * 因为响应头只有 unified-status=rejected 和两个 reset，拿不到百分比，
 * 旧逻辑退化成「取最早的重置」，于是按 5 小时窗口封，看着像 5 小时的锅。
 * ------------------------------------------------------------------ */
function usageSnapshot(fivePct: number, sevenPct: number, fiveReset: number | null, sevenReset: number | null): UsageSnapshot {
  return {
    ok: true,
    source: "headers",
    windows: {
      five_hour: { utilization: fivePct / 100, resetsAt: fiveReset },
      seven_day: { utilization: sevenPct / 100, resetsAt: sevenReset }
    },
    fetchedAt: NOW
  };
}

/* 只有 unified-status + reset，没有任何利用率 */
const bare = rl({ fiveHourUtilization: null, sevenDayUtilization: null });

{
  /* 账号上一次查到的用量：7 天 100% */
  const v = detectExhaustion({
    status: 429,
    message: "Rate limited",
    rateLimit: bare,
    usage: usageSnapshot(22, 100, FIVE_H_RESET, SEVEN_D_RESET),
    nowSec: NOW
  });
  eq("无利用率 + 用量快照 7d=100%：封到 7 天窗口", v.resetAt, SEVEN_D_RESET);
  ok("原因里点名 7 天窗口", /7 天窗口/.test(v.reason), v.reason);
  ok("原因里不再只写「已打满」而没窗口名", /100%/.test(v.reason), v.reason);
}

{
  /* 用量快照说 5 天窗口才是满的 */
  const v = detectExhaustion({
    status: 429,
    message: "Rate limited",
    rateLimit: bare,
    usage: usageSnapshot(100, 40, FIVE_H_RESET, SEVEN_D_RESET),
    nowSec: NOW
  });
  eq("无利用率 + 用量快照 5h=100%：封到 5 小时窗口", v.resetAt, FIVE_H_RESET);
}

{
  /* 快照里 7 天的重置已经过期，响应头里也没给 7d 的重置 → 这个窗口封不了，只能试探 */
  const v = detectExhaustion({
    status: 429,
    message: "Rate limited",
    rateLimit: rl({ fiveHourUtilization: null, sevenDayUtilization: null, sevenDayReset: null }),
    usage: usageSnapshot(22, 100, FIVE_H_RESET, NOW - 60),
    nowSec: NOW
  });
  ok("过期的 7d 重置不参与封号", v.resetAt !== NOW - 60, String(v.resetAt));
  eq("退回到最早重置 + 6 小时封顶", v.resetAt, FIVE_H_RESET);
}

{
  /* 响应头给了 7d 的重置、快照说 7d 满 → 以响应头的重置为准（这是最常见的情况） */
  const v = detectExhaustion({
    status: 429,
    message: "Rate limited",
    rateLimit: bare,
    usage: usageSnapshot(22, 100, FIVE_H_RESET, NOW - 60),
    nowSec: NOW
  });
  eq("快照说满 + 响应头给重置：按响应头的 7d 重置封", v.resetAt, SEVEN_D_RESET);
}

{
  /* per-window 状态：上游直接标了 7d rejected */
  const v = detectExhaustion({
    status: 429,
    message: "Rate limited",
    rateLimit: rl({ fiveHourUtilization: null, sevenDayUtilization: null, fiveHourStatus: "allowed", sevenDayStatus: "rejected" }),
    nowSec: NOW
  });
  eq("7d 状态 rejected：封到 7 天窗口", v.resetAt, SEVEN_D_RESET);
  ok("原因提到 7 天窗口", /7 天窗口/.test(v.reason), v.reason);
}

{
  /* 只有 representative-claim 指明 7d */
  const v = detectExhaustion({
    status: 429,
    message: "Rate limited",
    rateLimit: rl({ fiveHourUtilization: null, sevenDayUtilization: null, representativeClaim: "seven_day" }),
    nowSec: NOW
  });
  eq("claim=seven_day：封到 7 天窗口", v.resetAt, SEVEN_D_RESET);
  ok("原因说明是上游指名的窗口", /约束窗口/.test(v.reason), v.reason);
}

{
  /* 什么线索都没有 → 试探，并且原因里要老实说 */
  const v = detectExhaustion({
    status: 429,
    message: "Rate limited",
    rateLimit: bare,
    nowSec: NOW
  });
  eq("无任何窗口线索：按最早重置试探", v.resetAt, FIVE_H_RESET);
  ok("原因里说明是试探", /试探/.test(v.reason), v.reason);
}

console.log("\n" + (fail === 0 ? "PASS " + pass + "   FAIL 0" : "PASS " + pass + "   FAIL " + fail));
if (fail) {
  console.log("失败项：");
  for (const f of failures) console.log("  - " + f);
  process.exit(1);
}
