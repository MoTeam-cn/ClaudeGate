import { lex, type Tok } from "./lex.ts";

/**
 * 语法。受限子集，足够表达 SHA-256/HMAC 那种纯计算代码：
 * function / var / let / if / else / for / while / return
 * 以及 算术、位运算、比较、逻辑、调用、下标、赋值、数组字面量。
 * 凡是解析不了的一律抛错 —— 宁可编译失败，也不要生成跑不对的字节码。
 */
export type Node =
  | { t: "num"; v: number }
  | { t: "str"; v: string }
  | { t: "id"; name: string }
  | { t: "bin"; op: string; l: Node; r: Node }
  | { t: "un"; op: string; e: Node }
  | { t: "call"; callee: Node; args: Node[] }
  | { t: "member"; obj: Node; prop: string }
  | { t: "index"; obj: Node; idx: Node }
  | { t: "assign"; target: Node; value: Node }
  | { t: "array"; items: Node[] }
  | { t: "ternary"; test: Node; cons: Node; alt: Node }
  | { t: "cond"; op: string; l: Node; r: Node };

export type Stmt =
  | { t: "var"; name: string; init: Node | null }
  | { t: "expr"; e: Node }
  | { t: "if"; test: Node; cons: Stmt; alt: Stmt | null }
  | { t: "for"; init: Stmt | null; test: Node | null; update: Node | null; body: Stmt }
  | { t: "while"; test: Node; body: Stmt }
  | { t: "return"; e: Node | null }
  | { t: "block"; body: Stmt[] }
  | { t: "empty" };

export interface Func {
  name: string;
  params: string[];
  body: Stmt;
}

class Parser {
  private i = 0;
  private t: Tok[];
  constructor(t: Tok[]) {
    this.t = t;
  }

  private peek(off = 0): Tok {
    return this.t[Math.min(this.i + off, this.t.length - 1)]!;
  }
  private next(): Tok {
    return this.t[this.i++]!;
  }
  private is(v: string): boolean {
    const p = this.peek();
    return p.k === "op" && p.v === v;
  }
  private eat(v: string): void {
    if (!this.is(v)) throw new Error("parse: 期望 " + v + "，实际 " + JSON.stringify(this.peek()));
    this.i++;
  }
  private ident(): string {
    const p = this.next();
    if (p.k !== "id") throw new Error("parse: 期望标识符，实际 " + JSON.stringify(p));
    return p.v;
  }

  programs(): Func[] {
    const out: Func[] = [];
    while (this.peek().k !== "eof") out.push(this.func());
    return out;
  }

  private func(): Func {
    this.eat("function");
    const name = this.ident();
    this.eat("(");
    const params: string[] = [];
    if (!this.is(")")) {
      params.push(this.ident());
      while (this.is(",")) {
        this.i++;
        params.push(this.ident());
      }
    }
    this.eat(")");
    return { name, params, body: this.block() };
  }

  private block(): Stmt {
    this.eat("{");
    const body: Stmt[] = [];
    while (!this.is("}")) body.push(this.stmt());
    this.eat("}");
    return { t: "block", body };
  }

  private stmt(): Stmt {
    const p = this.peek();
    if (p.k === "op") {
      if (p.v === "var" || p.v === "let") {
        this.i++;
        const name = this.ident();
        let init: Node | null = null;
        if (this.is("=")) {
          this.i++;
          init = this.expr();
        }
        this.eat(";");
        return { t: "var", name, init };
      }
      if (p.v === "if") {
        this.i++;
        this.eat("(");
        const test = this.expr();
        this.eat(")");
        const cons = this.stmt();
        let alt: Stmt | null = null;
        if (this.is("else")) {
          this.i++;
          alt = this.stmt();
        }
        return { t: "if", test, cons, alt };
      }
      if (p.v === "for") {
        this.i++;
        this.eat("(");
        let init: Stmt | null = null;
        if (!this.is(";")) {
          if (this.is("var") || this.is("let")) {
            this.i++;
            const name = this.ident();
            let v: Node | null = null;
            if (this.is("=")) {
              this.i++;
              v = this.expr();
            }
            init = { t: "var", name, init: v };
          } else {
            init = { t: "expr", e: this.expr() };
          }
        }
        this.eat(";");
        const test = this.is(";") ? null : this.expr();
        this.eat(";");
        const update = this.is(")") ? null : this.expr();
        this.eat(")");
        return { t: "for", init, test, update, body: this.stmt() };
      }
      if (p.v === "while") {
        this.i++;
        this.eat("(");
        const test = this.expr();
        this.eat(")");
        return { t: "while", test, body: this.stmt() };
      }
      if (p.v === "return") {
        this.i++;
        const e = this.is(";") ? null : this.expr();
        this.eat(";");
        return { t: "return", e };
      }
      if (p.v === "{") return this.block();
      if (p.v === ";") {
        this.i++;
        return { t: "empty" };
      }
    }
    const e = this.expr();
    this.eat(";");
    return { t: "expr", e };
  }

  private expr(): Node {
    return this.assign();
  }

  private assign(): Node {
    const left = this.ternary();
    if (this.is("=")) {
      this.i++;
      const value = this.assign();
      if (left.t !== "id" && left.t !== "index") throw new Error("parse: 赋值目标不合法");
      return { t: "assign", target: left, value };
    }
    return left;
  }

  private ternary(): Node {
    const test = this.logicOr();
    if (this.is("?")) {
      this.i++;
      const cons = this.assign();
      this.eat(":");
      const alt = this.assign();
      return { t: "ternary", test, cons, alt };
    }
    return test;
  }

  private logicOr(): Node {
    let l = this.logicAnd();
    while (this.is("||")) {
      this.i++;
      l = { t: "cond", op: "||", l, r: this.logicAnd() };
    }
    return l;
  }

  private logicAnd(): Node {
    let l = this.bitOr();
    while (this.is("&&")) {
      this.i++;
      l = { t: "cond", op: "&&", l, r: this.bitOr() };
    }
    return l;
  }

  private bin(next: () => Node, ops: string[]): Node {
    let l = next();
    for (;;) {
      const p = this.peek();
      if (p.k !== "op" || !ops.includes(p.v)) return l;
      this.i++;
      l = { t: "bin", op: p.v, l, r: next() };
    }
  }

  private bitOr(): Node {
    return this.bin(() => this.bitXor(), ["|"]);
  }
  private bitXor(): Node {
    return this.bin(() => this.bitAnd(), ["^"]);
  }
  private bitAnd(): Node {
    return this.bin(() => this.equality(), ["&"]);
  }
  private equality(): Node {
    return this.bin(() => this.relational(), ["===", "!=="]);
  }
  private relational(): Node {
    return this.bin(() => this.shift(), ["<", "<=", ">", ">="]);
  }
  private shift(): Node {
    return this.bin(() => this.additive(), ["<<", ">>", ">>>"]);
  }
  private additive(): Node {
    return this.bin(() => this.multiplicative(), ["+", "-"]);
  }
  private multiplicative(): Node {
    return this.bin(() => this.unary(), ["*", "/", "%"]);
  }

  private unary(): Node {
    const p = this.peek();
    if (p.k === "op" && ["-", "!", "~"].includes(p.v)) {
      this.i++;
      return { t: "un", op: p.v, e: this.unary() };
    }
    return this.postfix();
  }

  private postfix(): Node {
    let e = this.primary();
    for (;;) {
      if (this.is(".")) {
        this.i++;
        e = { t: "member", obj: e, prop: this.ident() };
        continue;
      }
      if (this.is("[")) {
        this.i++;
        const idx = this.expr();
        this.eat("]");
        e = { t: "index", obj: e, idx };
        continue;
      }
      if (this.is("(")) {
        this.i++;
        const args: Node[] = [];
        if (!this.is(")")) {
          args.push(this.expr());
          while (this.is(",")) {
            this.i++;
            args.push(this.expr());
          }
        }
        this.eat(")");
        e = { t: "call", callee: e, args };
        continue;
      }
      return e;
    }
  }

  private primary(): Node {
    const p = this.peek();
    if (p.k === "num") {
      this.i++;
      return { t: "num", v: p.v };
    }
    if (p.k === "str") {
      this.i++;
      return { t: "str", v: p.v };
    }
    if (p.k === "id") {
      this.i++;
      return { t: "id", name: p.v };
    }
    if (p.k === "op" && p.v === "(") {
      this.i++;
      const e = this.expr();
      this.eat(")");
      return e;
    }
    if (p.k === "op" && p.v === "[") {
      this.i++;
      const items: Node[] = [];
      if (!this.is("]")) {
        items.push(this.expr());
        while (this.is(",")) {
          this.i++;
          items.push(this.expr());
        }
      }
      this.eat("]");
      return { t: "array", items };
    }
    throw new Error("parse: 看不懂的 token " + JSON.stringify(p));
  }
}

export function parse(src: string): Func[] {
  return new Parser(lex(src)).programs();
}
