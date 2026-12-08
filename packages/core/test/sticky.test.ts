/**
 * 会话粘性存储。
 *
 * 重点是三条：「钉住的不老化」「钉住的关系跨重启还在」「解锁后回到自动」。
 * 这三条任何一条坏掉，用户在面板上手动调的结果就会自己消失 —— 比没有这功能更糟。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { openDatabase } from "../src/store/db.ts";
import { createSettingsStore } from "../src/store/settings.ts";
import { createStickyStore, UNNAMED } from "../src/pool/sticky.ts";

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

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cg-sticky-"));
const db = openDatabase(dir);
const settings = createSettingsStore(db);

const accs = [
  { id: "a1", label: "主力号" },
  { id: "a2", label: "备用号" }
] as unknown as Parameters<ReturnType<typeof createStickyStore>["entries"]>[0];

console.log("=== 基本读写 ===");
const store = createStickyStore(settings);
store.set("k1", { accountId: "a1", at: Date.now(), since: Date.now(), label: "会话 1", source: "session", pinned: false });
eq("能写入", store.size(), 1);
eq("能读出", store.get("k1")?.accountId, "a1");

const view = store.entries(accs);
eq("视图带账号名", view[0]?.accountLabel, "主力号");
eq("默认未钉住", view[0]?.pinned, false);

console.log("=== 钉住 ===");
const pinned = store.pin("k1", "a2", "会话 1", accs);
eq("钉住后账号变了", pinned?.accountId, "a2");
eq("钉住标记", pinned?.pinned, true);
eq("账号不存在时返回 null", store.pin("k1", "nope", undefined, accs), null);

console.log("=== 钉住的不老化 ===");
const old = Date.now() - 10 * 86_400_000;
store.set("k2", { accountId: "a1", at: old, since: old, label: "会话 2", source: "session", pinned: true });
store.set("k3", { accountId: "a1", at: old, since: old, label: "会话 3", source: "session", pinned: false });
store.prune(Date.now(), 30 * 60 * 1000, 100);
eq("自动的过期了", store.get("k3"), undefined);
ok("钉住的还在", store.get("k2") !== undefined);

console.log("=== 上限淘汰不动钉住的 ===");
const big = createStickyStore(null);
const now = Date.now();
for (let i = 0; i < 20; i++) {
  big.set("auto" + i, { accountId: "a1", at: now - i * 1000, since: now, label: "x", source: "session", pinned: false });
}
big.set("keep", { accountId: "a1", at: now - 999_000, since: now, label: "钉的", source: "session", pinned: true });
big.prune(now, 60 * 60 * 1000, 5);
eq("压到上限", big.size(), 5);
ok("钉住的最老也没被淘汰", big.get("keep") !== undefined);

console.log("=== 解锁回到自动 ===");
store.unpin("k1");
eq("解锁后 pinned=false", store.get("k1")?.pinned, false);
eq("解锁后账号不变", store.get("k1")?.accountId, "a2");

console.log("=== 跨重启 ===");
store.pin("k1", "a1", "会话 1", accs);
const raw = settings.get("sessionPins");
ok("落库了", !!raw && raw.includes("a1"));
const reopened = createStickyStore(createSettingsStore(openDatabase(dir)));
const restored = reopened.get("k1");
eq("重启后还在", restored?.accountId, "a1");
eq("重启后仍是钉住", restored?.pinned, true);
eq("重启后标签还在", restored?.label, "会话 1");

console.log("=== 默认名 ===");
eq("未命名会话有兜底名", UNNAMED.session.length > 0, true);

db.close();
console.log("\nPASS " + pass + "   FAIL " + fail);
process.exit(fail === 0 ? 0 : 1);
