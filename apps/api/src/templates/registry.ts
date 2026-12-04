import fs from "node:fs";
import path from "node:path";

/**
 * 模板系统。
 *
 * 「模板」= 一个能独立挂载的前端产物目录，里面有 index.html，
 * 打包工具不限（默认那个是 Vite 打的 Vue）。挂载点是 /panel/t/<id>/。
 *
 * 之所以能「任意目录都能挂」，是因为模板产物用的是**相对资源路径 + hash 路由**：
 * 打包时 base 设成 "./"，资源就相对当前文档解析，路由不碰 pathname。
 * 于是同一份产物放在 /panel/t/a/ 和 /panel/t/b/ 下都能跑 —— 这是模板能互换的前提。
 *
 * 两个来源：
 *   builtin  —— 镜像里的 apps/web/dist，id 固定为 default，删不掉
 *   user     —— DATA_DIR/templates/<id>/，用户自己丢进去，热扫描（不用重启）
 *
 * 每个模板可以带一个 manifest.json：{ name, version, description, author }。
 * 没有也能用，名字就退回目录名。
 */
export interface TemplateEntry {
  id: string;
  name: string;
  version: string;
  description: string;
  author: string;
  /** 内置模板不能删，也不占 DATA_DIR */
  builtin: boolean;
  /** 磁盘目录（绝对路径） */
  dir: string;
}

export interface TemplateView extends TemplateEntry {
  active: boolean;
  /** 挂载路径，前端用它跳转 */
  mount: string;
}

export interface TemplateRegistry {
  list(): TemplateEntry[];
  get(id: string): TemplateEntry | null;
  /** 带 active 标记的视图，给接口用 */
  views(): TemplateView[];
  activeId(): string;
  /** 切换；id 不存在或产物缺失时返回 false */
  activate(id: string): boolean;
  /** 注销一个用户模板（删目录）。内置的、正在用的都不许删 */
  remove(id: string): { ok: boolean; reason?: string };
  /** 用户模板根目录，第一次用时建出来 */
  userDir(): string;
}

const ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const SETTING_KEY = "activeTemplate";
const BUILTIN_ID = "default";

export interface RegistryOptions {
  builtinDir: string;
  userDir: string;
  /** 挂载前缀，来自 PANEL_PATH（默认 /panel）。模板挂到 <前缀>/t/<id>/ */
  mountPrefix: string;
  settings: { get(key: string, fallback?: string): string | undefined; set(key: string, value: string): void };
}

function safeId(id: string): string {
  /* 目录名直接来自 URL 片段，必须挡住 ../ 这类东西 */
  return ID_RE.test(id) ? id : "";
}

/** 读一个目录成模板条目；没有 index.html 就当它不存在 */
function readEntry(dir: string, id: string, builtin: boolean): TemplateEntry | null {
  try {
    if (!fs.statSync(dir).isDirectory()) return null;
  } catch {
    return null;
  }
  if (!fs.existsSync(path.join(dir, "index.html"))) return null;

  let meta: Record<string, unknown> = {};
  try {
    const raw = fs.readFileSync(path.join(dir, "manifest.json"), "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) meta = parsed as Record<string, unknown>;
  } catch {
    /* 没有 manifest 或不是合法 JSON —— 用默认值，不因此拒绝这个模板 */
  }

  const pick = (k: string, fallback: string): string =>
    typeof meta[k] === "string" && (meta[k] as string).trim() ? (meta[k] as string).trim() : fallback;

  return {
    id,
    name: pick("name", id),
    version: pick("version", "0.0.0"),
    description: pick("description", ""),
    author: pick("author", ""),
    builtin,
    dir
  };
}

export function createTemplateRegistry(opts: RegistryOptions): TemplateRegistry {
  function list(): TemplateEntry[] {
    const out: TemplateEntry[] = [];

    const builtin = readEntry(opts.builtinDir, BUILTIN_ID, true);
    if (builtin) out.push(builtin);

    /* 用户模板：每次调用都重扫，丢个文件夹进去就生效，不用重启 */
    let names: string[] = [];
    try {
      names = fs
        .readdirSync(opts.userDir, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name)
        .sort();
    } catch {
      names = [];
    }
    for (const name of names) {
      const id = safeId(name);
      if (!id || id === BUILTIN_ID) continue;
      const entry = readEntry(path.join(opts.userDir, id), id, false);
      if (entry) out.push(entry);
    }

    return out;
  }

  function get(id: string): TemplateEntry | null {
    const want = safeId(id);
    if (!want) return null;
    return list().find((t) => t.id === want) ?? null;
  }

  function activeId(): string {
    const saved = opts.settings.get(SETTING_KEY, BUILTIN_ID) ?? BUILTIN_ID;
    /* 存的那个模板可能已经被删了 —— 回退到内置，不要让 /panel 404 */
    return get(saved) ? saved : BUILTIN_ID;
  }

  function views(): TemplateView[] {
    const act = activeId();
    return list().map((t) => ({
      ...t,
      active: t.id === act,
      mount: opts.mountPrefix + "/t/" + t.id + "/"
    }));
  }

  function activate(id: string): boolean {
    const entry = get(id);
    if (!entry) return false;
    opts.settings.set(SETTING_KEY, entry.id);
    return true;
  }

  function remove(id: string): { ok: boolean; reason?: string } {
    const entry = get(id);
    if (!entry) return { ok: false, reason: "模板不存在" };
    if (entry.builtin) return { ok: false, reason: "内置模板不能删除" };
    if (entry.id === activeId()) return { ok: false, reason: "正在使用的模板不能删除，先切到别的" };
    try {
      fs.rmSync(entry.dir, { recursive: true, force: true });
      return { ok: true };
    } catch (e) {
      return { ok: false, reason: e instanceof Error ? e.message : String(e) };
    }
  }

  function userDir(): string {
    try {
      fs.mkdirSync(opts.userDir, { recursive: true });
    } catch {
      /* 建不出来就让后面 readdir 自己失败，不该在这里抛 */
    }
    return opts.userDir;
  }

  return { list, get, views, activeId, activate, remove, userDir };
}
