#!/usr/bin/env node
/**
 * 编译产物里的 `#core/xxx` 换成相对路径。
 *
 * 源码里用 `#core/*`（package.json 的 imports 映射）是为了摆脱 `../../`，
 * Node 直接跑 TS 时能解析；但 tsc 不会重写这类非相对说明符，
 * 于是 dist 里的 import 仍然写着 `#core/xxx`，而映射指向 src（TS 源码）——
 * 用 node 跑 dist 就会去加载 .ts 文件。这里编译后统一改成相对路径。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const distSrc = path.join(pkgRoot, "dist", "src");

function walk(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name.endsWith(".js")) out.push(p);
  }
  return out;
}

let changed = 0;
for (const file of walk(distSrc)) {
  const dir = path.dirname(file);
  const before = fs.readFileSync(file, "utf8");
  const after = before.replace(/(from\s+|import\s*\(\s*)(["'])#core\/([^"']+)\2/g, (_m, lead, q, rest) => {
    let rel = path.relative(dir, path.join(distSrc, rest)).split(path.sep).join("/");
    if (!rel.startsWith(".")) rel = "./" + rel;
    if (!rel.endsWith(".js")) rel += ".js";
    return lead + q + rel + q;
  });
  if (after !== before) {
    fs.writeFileSync(file, after);
    changed++;
  }
}
console.log("dist: rewrote #core/* in " + changed + " file(s)");
