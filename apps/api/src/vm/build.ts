import { createHash, randomBytes } from "node:crypto";

import { compile } from "./gen.ts";
import { OP } from "./isa.ts";
import { parse } from "./parse.ts";
import { SIGN_PROGRAM } from "./program.ts";
import { VM_RUNTIME } from "./runtime.ts";

/**
 * 把签名程序编译成字节码，再打包成一段「只有 VM 能读懂」的脚本。
 *
 * 层层加密的取舍说清楚：
 *   · 指令流 + 常量池 → JSON → XOR（随机 32 字节密钥）→ base64。静态看不到 SHA 常量表，
 *     也看不到算法结构（因为压根不是 JS 表达式了）。
 *   · 操作码再做一次置换，跑起来才反查回 ISA 编号。
 *   · 内建成员名进字符串表，逐字符异或。
 * 但这仍然是**可逆**的：谁都能在浏览器里 hook 出 __cgSign 的输入输出。混淆提高的是
 * 抄走成本，不是保密 —— 真正的密钥是会话票据，不在脚本里。
 */

const STRTAB = ["charCodeAt", "push", "toUpperCase", "toString", "concat", "bad opcode"];

function encrypt(text: string, key: Buffer): string {
  const src = Buffer.from(text, "utf8");
  const out = Buffer.alloc(src.length);
  for (let i = 0; i < src.length; i++) out[i] = src[i]! ^ key[i % key.length]!;
  return out.toString("base64");
}

function xorStr(text: string, key: number[]): string {
  const out: number[] = [];
  for (let i = 0; i < text.length; i++) out.push(text.charCodeAt(i) ^ key[i % key.length]!);
  return Buffer.from(out).toString("base64");
}

/**
 * 操作码置换：P[isa] = 存储编号。
 * 必须是一张**完整的双射**（0..255 全排列）—— 只换一部分会和恒等项撞车，
 * 反查表就被覆盖成错的（第一版就踩了这个坑，运行时报 bad opcode）。
 */
function permutation(): number[] {
  const img = Array.from({ length: 256 }, (_, i) => i);
  for (let i = 255; i > 0; i--) {
    const j = randomBytes(1)[0]! % (i + 1);
    [img[i], img[j]] = [img[j]!, img[i]!];
  }
  void OP;
  return img;
}

export interface BuiltScript {
  /** 最终下发文本 */
  code: string;
  /** 内容哈希前 16 位，用作 URL 里的 hash 段 */
  hash: string;
  /** 字节码条数，便于测试与日志 */
  insCount: number;
}

export function buildSignScript(): BuiltScript {
  const funcs = parse(SIGN_PROGRAM);
  const program = compile(funcs, "sign");
  const perm = permutation();

  /* 指令流里的操作码换成置换后的编号 */
  const code = program.code.slice();
  for (let i = 0; i < code.length; i += 3) code[i] = perm[code[i]!]!;

  const key = randomBytes(32);
  const payload = JSON.stringify({
    c: code,
    k: program.consts,
    f: program.funcs.map((f) => ({ s: f.slots, e: f.entry * 3 })),
    /* 函数下标表也留着：VM 的 CALL 指令用的是下标 */
    n: program.funcs.map((f) => f.argc)
  });

  const body = VM_RUNTIME
    .replace("__PERM__", JSON.stringify(perm))
    .replace("__CODE__", encrypt(payload, key))
    .replace("__KEY__", JSON.stringify([...key]))
    .replace("__STRTAB__", JSON.stringify(STRTAB.map((s) => xorStr(s, [17, 43, 89]))))
    .replace("__ENTRY__", String(program.funcs.findIndex((f) => f.name === "sign")));

  const code_text = "(function(){\"use strict\";\n" + body + "\n})();";

  /* 哈希只算有效载荷（解释器骨架每次构建都一样） */
  const hashSrc = payload + "|" + code_text.length + "|" + key.toString("hex");
  const hash = createHash("sha256").update(hashSrc).digest("hex").slice(0, 16);

  return { code: code_text, hash, insCount: program.code.length / 3 };
}
