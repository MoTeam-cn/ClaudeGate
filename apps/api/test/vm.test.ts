/**
 * 字节码虚拟机用例。
 *
 * 签名脚本已经不是 JS 源码，而是「解释器 + 加密字节码」。这里验证最要紧的一条：
 * VM 算出来的 HMAC 必须和 node:crypto 一字不差（含多字节 UTF-8 和空 body）。
 * 顺手验一下混淆的薄弱点有没有回潮 —— 比如 SHA 常量表以明文形式漏进脚本。
 */
import { createHash, createHmac } from "node:crypto";

import { buildSignScript } from "../src/vm/build.ts";
import { parse } from "../src/vm/parse.ts";
import { compile } from "../src/vm/gen.ts";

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

console.log("=== 编译器 ===");
const prog = compile(parse(`
function add(a, b) { return a + b; }
function main() { return add(3, 4); }
`), "main");
ok("编译产出指令流", prog.code.length > 0 && prog.code.length % 3 === 0);
ok("函数表里有 main", prog.funcs.some((f) => f.name === "main"));

console.log("=== 虚拟机执行 ===");
const built = buildSignScript();
globalThis.window = globalThis as never;
(globalThis as unknown as { atob: (s: string) => string }).atob = (s: string) =>
  Buffer.from(s, "base64").toString("binary");
new Function(built.code)();
const signFn = (globalThis as unknown as { __cgSign: Function }).__cgSign;
ok("脚本挂载 __cgSign", typeof signFn === "function");

const ticket = "p1.eyJ2IjoxfQ.test-ticket-value";
const cases: Array<[string, string, string, string, string]> = [
  ["GET", "/api/accounts", "1796557000", "nonce-1", ""],
  ["POST", "/api/settings", "1796557001", "nonce-2", '{"a":1}'],
  ["GET", "/api/overview", "1796557002", "中文 nonce", "汉字 body 测试"]
];
for (const [m, p, ts, n, body] of cases) {
  const got = signFn(ticket, m, p, ts, n, body) as { sign: string; payload: string };
  const payload = [m.toUpperCase(), p, ts, n, createHash("sha256").update(body, "utf8").digest("hex")].join("\n");
  const expect = createHmac("sha256", ticket).update(payload, "utf8").digest("hex");
  ok("VM 签名 == node:crypto（" + m + " " + p + "）", got.sign === expect, got.sign + " vs " + expect);
  ok("payload 与后端拼接一致（" + p + "）", got.payload === payload);
}

console.log("=== 混淆强度 ===");
ok("脚本里没有明文 SHA-256 K 常量", !built.code.toLowerCase().includes("428a2f98"));
ok("脚本里没有明文 'sha256' 字样", !built.code.toLowerCase().includes("sha256"));
ok("脚本里没有明文 'hmac' 字样", !built.code.toLowerCase().includes("hmac"));
ok("脚本是数字流 + 编码表", /var B = "[A-Za-z0-9+/=]{500,}"/.test(built.code));
ok("地址 hash 是 16 位十六进制", /^[a-f0-9]{16}$/.test(built.hash));
ok("指令条数在合理区间", built.insCount > 500 && built.insCount < 5000, String(built.insCount));

console.log("\nPASS " + pass + "   FAIL " + fail);
/* 只设 exitCode：process.exit() 在 Windows 上会和 libuv 的 handle 关闭撞车，
   断言一挂退出码就变 127 —— 表现为「断言全 PASS 但测试脚本失败」。 */
process.exitCode = fail === 0 ? 0 : 1;
