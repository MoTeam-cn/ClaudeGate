/**
 * 词法。只服务一个目的：把签名程序（受限 JS 子集）切成交给编译器。
 * 不做模板串、不做正则、不做 JSX —— 那些签名程序里一个都没有。
 */
export type Tok =
  | { k: "num"; v: number }
  | { k: "str"; v: string }
  | { k: "id"; v: string }
  | { k: "op"; v: string }
  | { k: "eof" };

const OPS = [
  ">>>", "===", "!==", "<<", ">>", "<=", ">=", "&&", "||",
  "+", "-", "*", "/", "%", "&", "|", "^", "~", "!", "<", ">",
  "=", "(", ")", "{", "}", "[", "]", ",", ";", ".", ":", "?"
];

const KEYWORDS = new Set(["function", "var", "let", "if", "else", "for", "while", "return"]);

export function lex(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i]!;
    if (c === " " || c === "\n" || c === "\r" || c === "\t") {
      i++;
      continue;
    }
    /* 行注释（程序里用得上，编译后自然消失） */
    if (c === "/" && src[i + 1] === "/") {
      while (i < n && src[i] !== "\n") i++;
      continue;
    }
    if (c === "/" && src[i + 1] === "*") {
      i += 2;
      while (i < n && !(src[i] === "*" && src[i + 1] === "/")) i++;
      i += 2;
      continue;
    }
    if (c >= "0" && c <= "9") {
      let j = i;
      let text = "";
      if (c === "0" && (src[i + 1] === "x" || src[i + 1] === "X")) {
        j = i + 2;
        while (j < n && /[0-9a-fA-F]/.test(src[j]!)) j++;
        text = src.slice(i + 2, j);
        out.push({ k: "num", v: parseInt(text, 16) });
        i = j;
        continue;
      }
      while (j < n && /[0-9]/.test(src[j]!)) j++;
      text = src.slice(i, j);
      out.push({ k: "num", v: Number(text) });
      i = j;
      continue;
    }
    if (c === '"' || c === "'") {
      const quote = c;
      let j = i + 1;
      let v = "";
      while (j < n && src[j] !== quote) {
        if (src[j] === "\\") {
          const nx = src[j + 1]!;
          if (nx === "n") v += "\n";
          else if (nx === "t") v += "\t";
          else if (nx === "r") v += "\r";
          else v += nx;
          j += 2;
          continue;
        }
        v += src[j];
        j++;
      }
      out.push({ k: "str", v });
      i = j + 1;
      continue;
    }
    if (/[A-Za-z_$]/.test(c)) {
      let j = i;
      while (j < n && /[A-Za-z0-9_$]/.test(src[j]!)) j++;
      const word = src.slice(i, j);
      out.push({ k: KEYWORDS.has(word) ? "op" : "id", v: word });
      i = j;
      continue;
    }
    const hit = OPS.find((o) => src.startsWith(o, i));
    if (!hit) throw new Error("lex: 无法识别的字符 " + JSON.stringify(c) + " @" + i);
    out.push({ k: "op", v: hit });
    i += hit.length;
  }
  out.push({ k: "eof" });
  return out;
}
