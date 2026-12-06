import { computed, ref } from "vue";

import { get } from "@/api/client";

/**
 * 更新检查。
 *
 * 数据源两级：
 *   1. 服务端 GET /api/update —— 走网关自己的出口（可能配了代理），国内成功率高，首选
 *   2. 浏览器直连 api.github.com —— 服务端也没网时兜底
 *
 * 结果缓存在 localStorage，6 小时过期。GitHub 匿名接口 60 次/小时，
 * 面板开开关关不该每次都去打；「重新检查」可以强制绕过。
 */
const CACHE_KEY = "cg_update_v1";
const TTL_MS = 6 * 3600 * 1000;
/** 仓库地址写在这，浏览器兜底要用 */
const REPO = "MoTeam-cn/ClaudeGate";

export interface UpdateInfo {
  checkedAt: number;
  current: string;
  latest: string | null;
  tag: string | null;
  url: string | null;
  publishedAt: string | null;
  notes: string | null;
  error: string | null;
  /** 这次结果是谁查到的 */
  via: "server" | "browser";
}

/** 0.4.0 / v0.4.0 / claudegate-v1.2.3 → [0,4,0] / [1,2,3] */
export function parseVersion(v: string | null | undefined): number[] {
  if (!v) return [0, 0, 0];
  const m = String(v).match(/(\d+\.\d+(?:\.\d+)?)/);
  if (!m) return [0, 0, 0];
  return m[1].split(".").map((n) => {
    const x = parseInt(n, 10);
    return Number.isFinite(x) ? x : 0;
  });
}

/** a 是否比 b 新 */
export function isNewer(a: string | null | undefined, b: string | null | undefined): boolean {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x > y) return true;
    if (x < y) return false;
  }
  return false;
}

function readCache(): UpdateInfo | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as UpdateInfo;
    parsed.latest = (parsed.latest ?? "").replace(/^v+/i, "") || null;
    return parsed && typeof parsed.checkedAt === "number" ? parsed : null;
  } catch {
    return null;
  }
}

function writeCache(info: UpdateInfo): void {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(info));
  } catch {
    /* 隐私模式写不进去就算了 */
  }
}

const info = ref<UpdateInfo | null>(readCache());
const checking = ref(false);

export function cacheFresh(now = Date.now()): boolean {
  const v = info.value;
  return !!v && now - v.checkedAt < TTL_MS;
}

/** 首选：服务端出口 */
async function fromServer(force: boolean): Promise<Partial<UpdateInfo>> {
  const r = await get<{
    ok: boolean; latest: string | null; tag: string | null; url: string | null;
    publishedAt: string | null; notes: string | null; error: string | null;
  }>("/update", force ? { force: 1 } : undefined);
  return {
    latest: r.latest ?? null,
    tag: r.tag ?? null,
    url: r.url ?? null,
    publishedAt: r.publishedAt ?? null,
    notes: r.notes ?? null,
    error: r.ok ? null : (r.error ?? "server error"),
    via: "server"
  };
}

/** 兜底：浏览器直连 */
async function fromBrowser(): Promise<Partial<UpdateInfo>> {
  const headers = { accept: "application/vnd.github+json" };
  const res = await fetch("https://api.github.com/repos/" + REPO + "/releases/latest", { headers });
  if (res.status === 404) {
    const tags = await fetch("https://api.github.com/repos/" + REPO + "/tags?per_page=1", { headers });
    if (!tags.ok) throw new Error("github tags HTTP " + tags.status);
    const list = (await tags.json()) as Array<{ name: string }>;
    const tag = list[0]?.name ?? null;
    return { latest: (tag ?? "").replace(/^v+/i, "") || null, tag, url: "https://github.com/" + REPO + "/releases", publishedAt: null, notes: null, via: "browser" };
  }
  if (!res.ok) throw new Error("github HTTP " + res.status);
  const rel = (await res.json()) as Record<string, unknown>;
  return {
    latest: String(rel.tag_name ?? rel.name ?? "").replace(/^v+/i, "") || null,
    tag: (rel.tag_name as string) ?? null,
    url: (rel.html_url as string) ?? null,
    publishedAt: (rel.published_at as string) ?? null,
    notes: typeof rel.body === "string" ? rel.body.slice(0, 1200) : null,
    via: "browser"
  };
}

/**
 * 检查更新。force=false 且缓存未过期时直接用缓存，不发请求。
 * current 由调用方传入（顶栏的 backendVersion）。
 */
export async function checkForUpdate(current: string, force = false): Promise<UpdateInfo | null> {
  /*
   * 缓存里有 latest，但当前版本比它更新 —— 说明缓存是旧的（刚发完版，
   * 或者最长 6 小时的 TTL 还没到）。这种情况不能直接用缓存，
   * 否则会出现「已是最新 / 最新版本 v1.1.1」这种自相矛盾的显示。
   */
  const cached = info.value;
  const staleVsCurrent = !!cached?.latest && !!current && isNewer(current, cached.latest);

  if (!force && cacheFresh() && !staleVsCurrent) {
    /* current 可能是空串（后端版本还没取到）—— 这时别拿它覆盖 */
    if (cached && current) info.value = { ...cached, current };
    return info.value;
  }
  checking.value = true;
  let patch: Partial<UpdateInfo> | null = null;
  let error: string | null = null;

  try {
    patch = await fromServer(force || staleVsCurrent);
  } catch (e) {
    /* 服务端不可用（没登录 / 后端也没网）→ 浏览器直连兜底 */
    try {
      patch = await fromBrowser();
    } catch (e2) {
      error = [e instanceof Error ? e.message : String(e), e2 instanceof Error ? e2.message : String(e2)]
        .filter(Boolean).join(" · ");
    }
  }

  info.value = {
    checkedAt: Date.now(),
    current,
    latest: patch?.latest ?? null,
    tag: patch?.tag ?? null,
    url: patch?.url ?? null,
    publishedAt: patch?.publishedAt ?? null,
    notes: patch?.notes ?? null,
    error: patch?.error ?? error,
    via: patch?.via ?? "server"
  };
  writeCache(info.value);
  checking.value = false;
  return info.value;
}

export function useUpdateCheck() {
  return {
    info,
    checking,
    hasUpdate: computed(() => {
      const v = info.value;
      /* 没有当前版本就没法比 —— 宁可不说「有新版」，也别报错版本 */
      if (!v || v.error || !v.current) return false;
      return isNewer(v.latest, v.current);
    }),
    checkForUpdate
  };
}
