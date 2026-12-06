/**
 * 自定义字节码指令集。
 *
 * 目标是让下发的签名脚本**不是可读的 JS**：运行时只有一台解释器 + 一段加密
 * 的数字流。常量池、指令流、操作码表三者都在运行时才成型。
 *
 * 栈式机：所有运算从栈上取参、结果压回栈。函数调用用帧槽位（slot）。
 */
export const OP = {
  HALT: 0,
  PUSH: 1, // 常量池下标
  LOAD: 2, // 槽位
  STORE: 3, // 槽位
  POP: 4,
  DUP: 5,
  SWAP: 6,
  ADD: 10,
  SUB: 11,
  MUL: 12,
  DIV: 13,
  MOD: 14,
  BAND: 15,
  BOR: 16,
  BXOR: 17,
  SHL: 18,
  SHR: 19,
  USHR: 20,
  BNOT: 21,
  NEG: 22,
  NOT: 23, // 逻辑非
  EQ: 30,
  NEQ: 31,
  LT: 32,
  LTE: 33,
  GT: 34,
  GTE: 35,
  JMP: 40,
  JZ: 41,
  JNZ: 42,
  CALLN: 50, // native 调用：id, 参数个数
  CALL: 51, // VM 函数调用：函数下标, 参数个数
  RET: 52,
  NEWARR: 60, // 元素个数
  AGET: 61,
  ASET: 62,
  ALEN: 63,
  APUSH: 64
} as const;

/** 每条指令有几个操作数（用于解码与跳转计算） */
export const ARGC: Record<number, number> = {
  [OP.HALT]: 0,
  [OP.PUSH]: 1,
  [OP.LOAD]: 1,
  [OP.STORE]: 1,
  [OP.POP]: 0,
  [OP.DUP]: 0,
  [OP.SWAP]: 0,
  [OP.ADD]: 0,
  [OP.SUB]: 0,
  [OP.MUL]: 0,
  [OP.DIV]: 0,
  [OP.MOD]: 0,
  [OP.BAND]: 0,
  [OP.BOR]: 0,
  [OP.BXOR]: 0,
  [OP.SHL]: 0,
  [OP.SHR]: 0,
  [OP.USHR]: 0,
  [OP.BNOT]: 0,
  [OP.NEG]: 0,
  [OP.NOT]: 0,
  [OP.EQ]: 0,
  [OP.NEQ]: 0,
  [OP.LT]: 0,
  [OP.LTE]: 0,
  [OP.GT]: 0,
  [OP.GTE]: 0,
  [OP.JMP]: 1,
  [OP.JZ]: 1,
  [OP.JNZ]: 1,
  [OP.CALLN]: 2,
  [OP.CALL]: 2,
  [OP.RET]: 0,
  [OP.NEWARR]: 1,
  [OP.AGET]: 0,
  [OP.ASET]: 0,
  [OP.ALEN]: 0,
  [OP.APUSH]: 0
};
