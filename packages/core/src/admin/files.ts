import fs from "node:fs";
import path from "node:path";

import type { Config } from "#core/types";

/**
 * 面板「文件」页的后端：**纯只读**。
 *
 * 红线：
 *   1. 没有任何写接口（不是靠参数控制，是压根没实现）
 *   2. 只能看两个根：数据目录 + 文档目录；`..` 与符号链接都逃不出去
 *   3. 主密钥、环境变量、证书私钥这类文件**按名字直接拒绝**，连内容大小都不告诉
 */

/** 名字命中就拒绝。命中即 403，不区分「读了但脱敏」 */
const DENY_NAMES: readonly RegExp[] = [
  /^\.env(\..*)?$/i,
  /^admin\.json$/i,
  /^credential\.json$/i,
  /^id_rsa/i,
  /\.(pem|key|p12|pfx|crt|cer)$/i,
  /^master\.key$/i
];

const IMAGE_EXT: ReadonlySet<string> = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".ico", ".bmp"]);
const MAX_TEXT_BYTES = 512 * 1024;
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;

export interface RootInfo {
  id: string;
  label: string;
  /** 面板上显示的相对根名，不透出宿主绝对路径 */
  available: boolean;
}

export interface FileEntry {
  name: string;
  path: string;
  dir: boolean;
  size: number;
  mtime: number;
}

function rootTable(cfg: Config): Array<{ id: string; label: string; dir: string }> {
  return [
    { id: "data", label: "data", dir: cfg.dataDir },
    { id: "docs", label: "docs", dir: cfg.docsDir }
  ];
}

export function fileRoots(cfg: Config): RootInfo[] {
  return rootTable(cfg).map((r) => {
    let available = false;
    try {
      available = fs.statSync(r.dir).isDirectory();
    } catch {
      available = false;
    }
    return { id: r.id, label: r.label, available };
  });
}

function denied(name: string): boolean {
  return DENY_NAMES.some((re) => re.test(name));
}

/** 把「根 + 相对路径」解析成真实绝对路径，任何越界都抛错 */
function resolveInside(cfg: Config, rootId: string, rel: string): { abs: string; rootAbs: string; rel: string } {
  const root = rootTable(cfg).find((r) => r.id === rootId);
  if (!root) throw new Error("未知的根目录：" + rootId);
  const rootAbs = path.resolve(root.dir);
  const cleanRel = String(rel ?? "").replace(/\\/g, "/").replace(/^\/+/, "");
  if (cleanRel.includes("\u0000")) throw new Error("路径非法");
  const abs = path.resolve(rootAbs, cleanRel);
  if (abs !== rootAbs && !abs.startsWith(rootAbs + path.sep)) throw new Error("路径越界，已拒绝");

  /* 符号链接检查：解析后仍必须落在根内，防止在根里放个软链指到 /etc */
  let realRoot = rootAbs;
  let realAbs = abs;
  try {
    realRoot = fs.realpathSync(rootAbs);
    realAbs = fs.realpathSync(abs);
  } catch {
    /* 目标还不存在（列目录时常见），用字面路径继续 */
  }
  if (realAbs !== realRoot && !realAbs.startsWith(realRoot + path.sep)) throw new Error("路径越界，已拒绝");

  const relOut = path.relative(rootAbs, abs).replace(/\\/g, "/");
  return { abs, rootAbs, rel: relOut };
}

export function filesList(cfg: Config, rootId: string, rel: string): { root: string; path: string; entries: FileEntry[] } {
  const { abs, rel: relOut } = resolveInside(cfg, rootId, rel);
  const st = fs.statSync(abs);
  if (!st.isDirectory()) throw new Error("不是一个目录：" + relOut);

  const entries: FileEntry[] = [];
  for (const name of fs.readdirSync(abs)) {
    if (name === "." || name === "..") continue;
    if (denied(name)) continue;
    const full = path.join(abs, name);
    let st2: fs.Stats;
    try {
      st2 = fs.lstatSync(full);
    } catch {
      continue;
    }
    /* 软链不展示：避免用户顺着它走出根目录（即便 resolveInside 也会挡） */
    if (st2.isSymbolicLink()) continue;
    entries.push({
      name,
      path: (relOut ? relOut + "/" : "") + name,
      dir: st2.isDirectory(),
      size: st2.isDirectory() ? 0 : st2.size,
      mtime: Math.floor(st2.mtimeMs / 1000)
    });
  }
  entries.sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name) : a.dir ? -1 : 1));
  return { root: rootId, path: relOut, entries };
}

export interface FilePreview {
  root: string;
  path: string;
  name: string;
  size: number;
  mtime: number;
  kind: "text" | "image" | "binary";
  text?: string;
  dataUrl?: string;
  truncated?: boolean;
  note?: string;
}

export function filesRead(cfg: Config, rootId: string, rel: string): FilePreview {
  const { abs, rel: relOut } = resolveInside(cfg, rootId, rel);
  const name = path.basename(abs);
  if (denied(name)) throw new Error("这个文件不允许预览：" + name);

  const st = fs.statSync(abs);
  if (st.isDirectory()) throw new Error("这是一个目录，用列目录接口");
  const ext = path.extname(name).toLowerCase();
  const base = { root: rootId, path: relOut, name, size: st.size, mtime: Math.floor(st.mtimeMs / 1000) };

  if (IMAGE_EXT.has(ext)) {
    if (st.size > MAX_IMAGE_BYTES) {
      return { ...base, kind: "binary", note: "图片超过 4MB，不预览" };
    }
    const mime = ext === ".svg" ? "image/svg+xml" : ext === ".png" ? "image/png" : ext === ".jpg" || ext === ".jpeg" ? "image/jpeg" : "image/" + ext.slice(1);
    return { ...base, kind: "image", dataUrl: "data:" + mime + ";base64," + fs.readFileSync(abs).toString("base64") };
  }

  const size = Math.min(st.size, MAX_TEXT_BYTES);
  const buf = Buffer.alloc(size);
  const fd = fs.openSync(abs, "r");
  try {
    fs.readSync(fd, buf, 0, size, 0);
  } finally {
    fs.closeSync(fd);
  }

  /* 前 8KB 里有 NUL 就当二进制，不给看内容 */
  const probe = buf.subarray(0, Math.min(8192, buf.length));
  if (probe.includes(0)) {
    return {
      ...base,
      kind: "binary",
      note: "二进制文件，只给元信息。前 32 字节：" + probe.subarray(0, 32).toString("hex")
    };
  }

  return {
    ...base,
    kind: "text",
    text: buf.toString("utf8"),
    truncated: st.size > MAX_TEXT_BYTES,
    ...(st.size > MAX_TEXT_BYTES ? { note: "只显示前 512KB" } : {})
  };
}
