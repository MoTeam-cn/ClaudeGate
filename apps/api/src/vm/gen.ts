import { OP } from "./isa.ts";
import type { Func, Node, Stmt } from "./parse.ts";

/**
 * 代码生成：AST → 字节码。
 *
 * 栈式机，函数用帧槽位。跳转先占位后回填。
 * 原生操作（charCodeAt / push / toString(16) 之类）编成 CALLN，由运行时那张
 * **运行时才解出来**的原生表提供 —— 下发脚本里看不到这些名字。
 */
export const NATIVES: Record<string, number> = {
  charCodeAt: 0,
  push: 1,
  toUpper: 2,
  strOf: 3,
  hex2: 4,
  concat: 5
};

export interface CompiledFunc {
  name: string;
  argc: number;
  slots: number;
  entry: number;
}

export interface Program {
  /** 扁平指令流：每条固定三元组 [op, a, b] */
  code: number[];
  consts: Array<number | string | number[]>;
  funcs: CompiledFunc[];
  entry: number;
}

class Gen {
  readonly consts: Array<number | string | number[]> = [];
  readonly funcs: CompiledFunc[] = [];
  private code: Array<{ op: number; a: number; b: number }> = [];
  private slots = new Map<string, number>();
  private slotCount = 0;

  constIdx(v: number | string | number[]): number {
    for (let i = 0; i < this.consts.length; i++) {
      const c = this.consts[i];
      if (typeof c === typeof v && c === v) return i;
    }
    this.consts.push(v);
    return this.consts.length - 1;
  }

  private emit(op: number, a = 0, b = 0): number {
    this.code.push({ op, a, b });
    return this.code.length - 1;
  }

  private slotOf(name: string): number {
    const s = this.slots.get(name);
    if (s === undefined) throw new Error("gen: 未声明的变量 " + name);
    return s;
  }

  private hoist(st: Stmt): void {
    if (st.t === "var") {
      if (!this.slots.has(st.name)) this.slots.set(st.name, this.slotCount++);
      return;
    }
    if (st.t === "block") for (const s of st.body) this.hoist(s);
    else if (st.t === "if") {
      this.hoist(st.cons);
      if (st.alt) this.hoist(st.alt);
    } else if (st.t === "for") {
      if (st.init) this.hoist(st.init);
      this.hoist(st.body);
    } else if (st.t === "while") this.hoist(st.body);
  }

  defineFuncs(funcs: Func[]): void {
    for (const f of funcs) this.funcs.push({ name: f.name, argc: f.params.length, slots: 0, entry: 0 });
  }

  compileFunc(index: number, f: Func): void {
    this.slots = new Map();
    this.slotCount = 0;
    for (const p of f.params) this.slots.set(p, this.slotCount++);
    this.hoist(f.body);
    const meta = this.funcs[index]!;
    meta.slots = this.slotCount;
    meta.entry = this.code.length;
    this.stmt(f.body);
    this.emit(OP.PUSH, this.constIdx(0));
    this.emit(OP.RET);
  }

  private stmt(st: Stmt): void {
    switch (st.t) {
      case "empty":
        return;
      case "block":
        for (const s of st.body) this.stmt(s);
        return;
      case "var": {
        if (st.init) this.expr(st.init);
        else this.emit(OP.PUSH, this.constIdx(0));
        this.emit(OP.STORE, this.slotOf(st.name));
        return;
      }
      case "expr":
        this.expr(st.e);
        this.emit(OP.POP);
        return;
      case "if": {
        this.expr(st.test);
        const jz = this.emit(OP.JZ, 0);
        this.stmt(st.cons);
        if (st.alt) {
          const jmp = this.emit(OP.JMP, 0);
          this.code[jz]!.a = this.code.length;
          this.stmt(st.alt);
          this.code[jmp]!.a = this.code.length;
        } else {
          this.code[jz]!.a = this.code.length;
        }
        return;
      }
      case "while": {
        const top = this.code.length;
        this.expr(st.test);
        const jz = this.emit(OP.JZ, 0);
        this.stmt(st.body);
        this.emit(OP.JMP, top);
        this.code[jz]!.a = this.code.length;
        return;
      }
      case "for": {
        if (st.init) this.stmt(st.init);
        const top = this.code.length;
        let jz = -1;
        if (st.test) {
          this.expr(st.test);
          jz = this.emit(OP.JZ, 0);
        }
        this.stmt(st.body);
        if (st.update) {
          this.expr(st.update);
          this.emit(OP.POP);
        }
        this.emit(OP.JMP, top);
        if (jz >= 0) this.code[jz]!.a = this.code.length;
        return;
      }
      case "return": {
        if (st.e) this.expr(st.e);
        else this.emit(OP.PUSH, this.constIdx(0));
        this.emit(OP.RET);
        return;
      }
    }
  }

  private expr(n: Node): void {
    switch (n.t) {
      case "num":
        this.emit(OP.PUSH, this.constIdx(n.v));
        return;
      case "str":
        this.emit(OP.PUSH, this.constIdx(n.v));
        return;
      case "id":
        this.emit(OP.LOAD, this.slotOf(n.name));
        return;
      case "array": {
        this.emit(OP.NEWARR, n.items.length);
        for (let i = 0; i < n.items.length; i++) {
          this.emit(OP.DUP);
          this.emit(OP.PUSH, this.constIdx(i));
          this.expr(n.items[i]!);
          this.emit(OP.ASET);
        }
        return;
      }
      case "member": {
        if (n.prop !== "length") throw new Error("gen: 不支持的成员 ." + n.prop);
        this.expr(n.obj);
        this.emit(OP.ALEN);
        return;
      }
      case "index":
        this.expr(n.obj);
        this.expr(n.idx);
        this.emit(OP.AGET);
        return;
      case "assign": {
        if (n.target.t === "id") {
          this.expr(n.value);
          this.emit(OP.DUP);
          this.emit(OP.STORE, this.slotOf(n.target.name));
          return;
        }
        if (n.target.t === "index") {
          this.expr(n.target.obj);
          this.expr(n.target.idx);
          this.expr(n.value);
          this.emit(OP.ASET);
          return;
        }
        throw new Error("gen: 赋值目标不合法");
      }
      case "un":
        this.expr(n.e);
        this.emit(n.op === "-" ? OP.NEG : n.op === "!" ? OP.NOT : OP.BNOT);
        return;
      case "bin": {
        this.expr(n.l);
        this.expr(n.r);
        const map: Record<string, number> = {
          "+": OP.ADD, "-": OP.SUB, "*": OP.MUL, "/": OP.DIV, "%": OP.MOD,
          "&": OP.BAND, "|": OP.BOR, "^": OP.BXOR,
          "<<": OP.SHL, ">>": OP.SHR, ">>>": OP.USHR,
          "===": OP.EQ, "!==": OP.NEQ,
          "<": OP.LT, "<=": OP.LTE, ">": OP.GT, ">=": OP.GTE
        };
        const op = map[n.op];
        if (op === undefined) throw new Error("gen: 不支持的运算符 " + n.op);
        this.emit(op);
        return;
      }
      case "cond": {
        this.expr(n.l);
        this.emit(OP.DUP);
        const jump = this.emit(n.op === "&&" ? OP.JZ : OP.JNZ, 0);
        this.emit(OP.POP);
        this.expr(n.r);
        this.code[jump]!.a = this.code.length;
        return;
      }
      case "ternary": {
        this.expr(n.test);
        const jz = this.emit(OP.JZ, 0);
        this.expr(n.cons);
        const jmp = this.emit(OP.JMP, 0);
        this.code[jz]!.a = this.code.length;
        this.expr(n.alt);
        this.code[jmp]!.a = this.code.length;
        return;
      }
      case "call": {
        if (n.callee.t !== "id") throw new Error("gen: 只支持直接调用");
        const name = n.callee.name;
        const fi = this.funcs.findIndex((f) => f.name === name);
        if (fi >= 0) {
          for (const a of n.args) this.expr(a);
          this.emit(OP.CALL, fi, n.args.length);
          return;
        }
        const nat = NATIVES[name];
        if (nat === undefined) throw new Error("gen: 未知调用 " + name);
        for (const a of n.args) this.expr(a);
        this.emit(OP.CALLN, nat, n.args.length);
        return;
      }
    }
  }

  finish(entryFunc: string): Program {
    /* 指令下标 → 字节偏移（每条固定 3 个数字） */
    const offsets = this.code.map((_, i) => i * 3);
    const code: number[] = [];
    for (let i = 0; i < this.code.length; i++) {
      const ins = this.code[i]!;
      const isJump = ins.op === OP.JMP || ins.op === OP.JZ || ins.op === OP.JNZ;
      code.push(ins.op, isJump ? offsets[ins.a] ?? code.length : ins.a, ins.b);
    }
    const entry = this.funcs.find((f) => f.name === entryFunc);
    if (!entry) throw new Error("gen: 找不到入口函数 " + entryFunc);
    return { code, consts: this.consts, funcs: this.funcs, entry: entry.entry * 3 };
  }
}

export function compile(funcs: Func[], entryFunc: string): Program {
  const g = new Gen();
  g.defineFuncs(funcs);
  for (let i = 0; i < funcs.length; i++) g.compileFunc(i, funcs[i]!);
  return g.finish(entryFunc);
}
