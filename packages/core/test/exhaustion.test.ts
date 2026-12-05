#!/usr/bin/env node
/**
 * 额度耗尽判定：封到什么时候。
 * 运行：node test/exhaustion.test.ts
 *
 * 关键回归：7 天窗口打满、5 小时窗口才 22% 时，
 * 不能拿 5 小时的重置去封号（那样 3 小时后放出来立刻又撞墙）。
 */

import { detectExhaustion } from "../src/pool/exhaustion.ts";
import type { RateLimitObservation } from "../src/types.ts";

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

console.log("\n" + (fail === 0 ? "PASS " + pass + "   FAIL 0" : "PASS " + pass + "   FAIL " + fail));
if (fail) {
  console.log("失败项：");
  for (const f of failures) console.log("  - " + f);
  process.exit(1);
}
