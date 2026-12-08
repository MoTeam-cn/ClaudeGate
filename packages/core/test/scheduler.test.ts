#!/usr/bin/env node
/**
 * 号池调度策略测试。
 * 运行：node test/scheduler.test.ts
 *
 * 只测挑号本身（sticky / balanced / 权重 / 健康度），不起网关，跑得快。
 */

import { createScheduler } from "#core/pool/scheduler";
import type { Account } from "#core/types";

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
function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function acct(id: string, weight = 1, status = "active"): Account {
  return {
    id,
    label: id,
    kind: "oauth",
    status,
    weight,
    cooldownUntil: null,
    exhaustedUntil: null,
    errorCount: 0,
    requestCount: 0
  } as unknown as Account;
}

function makeStore(list: Account[]): any {
  return {
    list: () => list,
    get: (id: string) => list.find((a) => a.id === id) ?? null,
    reviveDue: () => 0,
    markOk: () => {},
    markError: () => {},
    markExhausted: () => {},
    saveRateLimit: () => {},
    bumpRequest: () => {}
  };
}

const log: any = { debug() {}, info() {}, warn() {}, error() {} };

console.log("=== 调度器：策略与轮换 ===");

/* ---------- sticky：一个会话认准一个号 ---------- */
{
  const store = makeStore([acct("a1"), acct("a2")]);
  const s = createScheduler(store, log, () => ({ strategy: "sticky", stickyTtlMs: 60_000 }));

  const first = s.pick({ sessionKey: "S" });
  let stable = true;
  for (let i = 0; i < 20; i++) {
    if (s.pick({ sessionKey: "S" })?.id !== first?.id) stable = false;
  }
  ok("sticky：同一会话连挑 20 次都是同一个号", stable, "first=" + first?.id);

  /* 换一个会话键，应该轮到另一个号（轮询确实在动） */
  const other = s.pick({ sessionKey: "T" });
  ok("sticky：另一个会话轮到另一个号", !!other && other.id !== first?.id, "a=" + first?.id + " b=" + other?.id);
  s.stop();
}

/* ---------- balanced：窗口到了就换号 ---------- */
{
  const store = makeStore([acct("a1"), acct("a2")]);
  const s = createScheduler(store, log, () => ({ strategy: "balanced", stickyTtlMs: 40 }));

  const first = s.pick({ sessionKey: "S" });
  const inside = s.pick({ sessionKey: "S" });
  eq("balanced：窗口内仍然是同一个号", inside?.id, first?.id);

  await sleep(70);
  const after = s.pick({ sessionKey: "S" });
  ok("balanced：窗口过后换到另一个号", !!after && after.id !== first?.id,
    "first=" + first?.id + " after=" + after?.id);
  s.stop();
}

/* ---------- 权重 ---------- */
{
  const store = makeStore([acct("heavy", 3), acct("light", 1)]);
  const s = createScheduler(store, log, () => ({ strategy: "sticky", stickyTtlMs: 60_000 }));

  const picks: string[] = [];
  for (let i = 0; i < 4; i++) picks.push(s.pick({ sessionKey: "k" + i })?.id ?? "-");
  eq("weight=3 / 1：四笔里重的占三笔", picks.filter((x) => x === "heavy").length, 3);
  eq("weight=3 / 1：轻的占一笔", picks.filter((x) => x === "light").length, 1);
  s.stop();
}

/* ---------- 健康度 ---------- */
{
  const cooling = acct("cool");
  cooling.cooldownUntil = Math.floor(Date.now() / 1000) + 600;
  const store = makeStore([cooling, acct("off", 1, "disabled"), acct("ok")]);
  const s = createScheduler(store, log, () => ({ strategy: "sticky", stickyTtlMs: 60_000 }));

  const ids = new Set<string>();
  for (let i = 0; i < 6; i++) ids.add(s.pick({ sessionKey: "k" + i })?.id ?? "-");
  ok("冷却中 / 已停用的号不会被挑到", ids.size === 1 && ids.has("ok"), [...ids].join(","));
  s.stop();
}

/* ---------- exclude：本次调用里失败过的号要跳过 ---------- */
{
  const store = makeStore([acct("a1"), acct("a2")]);
  const s = createScheduler(store, log, () => ({ strategy: "sticky", stickyTtlMs: 60_000 }));

  const first = s.pick({ sessionKey: "S" });
  const second = s.pick({ sessionKey: "S", exclude: new Set([first!.id]) });
  ok("exclude 生效：跳过本次已失败的号", !!second && second.id !== first?.id,
    "first=" + first?.id + " second=" + second?.id);
  s.stop();
}

/* ---- 会话钉住：手动指定的关系要压过自动策略 ---- */
{
  const store = makeStore([acct("a1"), acct("a2")]);
  const s = createScheduler(store, log, () => ({ strategy: "balanced", stickyTtlMs: 1 }), null);
  const key = "sess-fixed";
  const first = s.pick({ sessionKey: key, sessionLabel: "会话 A", sessionSource: "session" });
  const other = store.list().find((a: Account) => a.id !== first?.id);
  ok("钉到另一个号", !!other && !!s.pin(key, other!.id, "会话 A"));
  const after = s.pick({ sessionKey: key, sessionLabel: "会话 A", sessionSource: "session" });
  ok("钉住后立刻生效（压过 balanced 窗口）", after?.id === other?.id, "after=" + after?.id);
  ok("面板能列出这条并标为钉住", s.stickyEntries().find((e) => e.sessionKey === key)?.pinned === true);
  s.unpin(key);
  ok("解锁后不再是钉住", s.stickyEntries().find((e) => e.sessionKey === key)?.pinned === false);
  s.stop();
}

console.log("\n" + (fail === 0 ? "PASS " + pass + "   FAIL 0" : "PASS " + pass + "   FAIL " + fail));
if (fail) {
  console.log("失败项：");
  for (const f of failures) console.log("  - " + f);
  process.exit(1);
}
