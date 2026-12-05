import fs from "node:fs";
import path from "node:path";

/**
 * 模板系统。
 *
 * 「模板」= 一个前端产物目录，里面有 index.html。
 *
 * **所有模板都挂在同一个地址 <PANEL_PATH>/ 上**，由后端决定此刻用哪一个 ——
 * URL 里没有模板 id，所以换模板不用改书签、也不暴露目录结构。
 * 能做到这一点靠两件事：产物用相对资源路径（base "./"）+ hash 路由（不碰 pathname）。
 *
 * 启用与否也由后端管（`templateDisabled` 设置项）：停用的模板不出现在可切换范围内，
 * 也不允许被激活。
 *
 * 两个来源：
 *   builtin  —— 镜像里的 apps/web/dist，id 固定为 default，删不掉
 *   user     —— DATA_DIR/templates/<id>/，用户自己丢进去，热扫描（不用重启）
 *
 * 每个模板可以带一个 manifest.json：{ name, version, description, author }。
 * 没有也能用，名字就退回目录名。
 */
/** 模板必须提供的语言。少一个就别注册 —— 面板切成英文时不该露出中文，反之亦然 */
export const TEMPLATE_LOCALES = ["zh-CN", "en-US"] as const;
export type TemplateLocale = (typeof TEMPLATE_LOCALES)[number];

export interface TemplateEntry {
  id: string;
  /** 按 DEFAULT_LOCALE 解析好的名字（给不需要多语言的场合，如 HTML 注入、日志） */
  name: string;
  version: string;
  /** 按 DEFAULT_LOCALE 解析好的描述 */
  description: string;
  /** 名字的多语言表；注册要求所有 TEMPLATE_LOCALES 都有 */
  nameI18n: Record<string, string>;
  descriptionI18n: Record<string, string>;
  /** 注册是否合格。不合格的模板能看见（好让人知道为什么），但不能启用/切换 */
  valid: boolean;
  invalidReason: string;
  author: string;
  /** 内置模板不能删，也不占 DATA_DIR */
  builtin: boolean;
  /** 磁盘目录（绝对路径） */
  dir: string;
}

export interface TemplateView extends TemplateEntry {
  /** 此刻正在用的那个 */
  active: boolean;
  /** 允许被激活吗；停用的模板只能看不能切 */
  enabled: boolean;
}

export interface TemplateRegistry {
  list(): TemplateEntry[];
  get(id: string): TemplateEntry | null;
  /** 带 active 标记的视图，给接口用 */
  views(): TemplateView[];
  activeId(): string;
  /** 当前生效的模板条目 */
  activeEntry(): TemplateEntry;
  /** 切换；id 不存在、产物缺失或被停用时返回 false */
  activate(id: string): boolean;
  /** 启用/停用一个模板；停用当前在用的那个会被拒绝 */
  setEnabled(id: string, enabled: boolean): { ok: boolean; reason?: string };
  /** 注销一个用户模板（删目录）。内置的、正在用的都不许删 */
  remove(id: string): { ok: boolean; reason?: string };
  /** 用户模板根目录，第一次用时建出来 */
  userDir(): string;
}

const ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
/** 解析默认用中文 —— 仓库自己的语言 */
const DEFAULT_LOCALE: TemplateLocale = "zh-CN";
const SETTING_KEY = "activeTemplate";
/** 停用的模板 id，逗号分隔 */
const DISABLED_KEY = "templateDisabled";
const BUILTIN_ID = "default";

export interface RegistryOptions {
  builtinDir: string;
  userDir: string;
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

  /*
   * name / description 支持两种写法：
   *   "name": "默认控制台"                                  ← 老写法，只能算单语
   *   "name": { "zh-CN": "默认控制台", "en-US": "Default console" }
   * 用户模板**必须**第二种且每种语言都写全，否则不给注册（valid=false + 原因）。
   */
  const i18nOf = (k: string, fallback: string): Record<string, string> => {
    const v = meta[k];
    const out: Record<string, string> = {};
    if (typeof v === "string" && v.trim()) {
      out[DEFAULT_LOCALE] = v.trim();
      return out;
    }
    if (v && typeof v === "object" && !Array.isArray(v)) {
      for (const [loc, s] of Object.entries(v as Record<string, unknown>)) {
        if (typeof s === "string" && s.trim()) out[loc] = s.trim();
      }
    }
    if (!Object.keys(out).length && fallback) out[DEFAULT_LOCALE] = fallback;
    return out;
  };

  const nameI18n = i18nOf("name", id);
  const descriptionI18n = i18nOf("description", "");

  /* 缺哪种语言就写清楚，别让用户对着一个「注册失败」猜 */
  const missing: string[] = [];
  if (builtin) {
    /* 内置模板自己保证齐全，缺了算我们的 bug，不必阻断运行 */
  } else {
    for (const loc of TEMPLATE_LOCALES) {
      if (!nameI18n[loc]) missing.push("name." + loc);
      if (!descriptionI18n[loc]) missing.push("description." + loc);
    }
  }
  const valid = missing.length === 0;
  const invalidReason = valid
    ? ""
    : "manifest.json 缺少多语言字段：" + missing.join("、") +
      "。要求形状：{\"name\":{\"zh-CN\":\"…\",\"en-US\":\"…\"},\"description\":{…}}";

  return {
    id,
    name: nameI18n[DEFAULT_LOCALE] ?? id,
    version: pick("version", "0.0.0"),
    description: descriptionI18n[DEFAULT_LOCALE] ?? "",
    nameI18n,
    descriptionI18n,
    valid,
    invalidReason,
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

  function disabled(): Set<string> {
    const raw = opts.settings.get(DISABLED_KEY, "") ?? "";
    return new Set(raw.split(",").map((s) => s.trim()).filter(Boolean));
  }

  function isEnabled(id: string): boolean {
    return !disabled().has(id);
  }

  function activeId(): string {
    const saved = opts.settings.get(SETTING_KEY, BUILTIN_ID) ?? BUILTIN_ID;
    const off = disabled();
    const hit = get(saved);
    /* 存的那个可能已经被删了，或者被停用了 —— 退到第一个还开着的模板 */
    if (hit && !off.has(hit.id)) return hit.id;
    const firstOn = list().find((t) => !off.has(t.id));
    /* 全被停用说明配置搞错了。与其给用户一个 503，不如回内置模板并留个警告 */
    return firstOn ? firstOn.id : BUILTIN_ID;
  }

  function activeEntry(): TemplateEntry {
    return get(activeId()) ?? {
      id: BUILTIN_ID,
      name: BUILTIN_ID,
      version: "0.0.0",
      description: "",
      nameI18n: { [DEFAULT_LOCALE]: BUILTIN_ID },
      descriptionI18n: {},
      valid: true,
      invalidReason: "",
      author: "",
      builtin: true,
      dir: opts.builtinDir
    };
  }

  function views(): TemplateView[] {
    const act = activeId();
    const off = disabled();
    return list().map((t) => ({
      ...t,
      active: t.id === act,
      enabled: !off.has(t.id)
    }));
  }

  function activate(id: string): boolean {
    const entry = get(id);
    if (!entry) return false;
    /* 注册不合格（比如 manifest 没写全多语言）的模板不给用，
       否则面板切成另一种语言就会露出没翻译的名字 */
    if (!entry.valid) return false;
    if (!isEnabled(entry.id)) return false;
    opts.settings.set(SETTING_KEY, entry.id);
    return true;
  }

  function setEnabled(id: string, enabled: boolean): { ok: boolean; reason?: string } {
    const entry = get(id);
    if (!entry) return { ok: false, reason: "模板不存在" };
    if (!entry.valid) return { ok: false, reason: entry.invalidReason };
    /* 停掉正在用的那个 = 面板立刻换掉，多半不是本意，直接拒掉 */
    if (!enabled && entry.id === activeId()) {
      return { ok: false, reason: "正在使用的模板不能停用，先切到别的" };
    }
    const off = disabled();
    if (enabled) off.delete(entry.id);
    else off.add(entry.id);
    opts.settings.set(DISABLED_KEY, Array.from(off).join(","));
    return { ok: true };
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

  return { list, get, views, activeId, activeEntry, activate, setEnabled, remove, userDir };
}
