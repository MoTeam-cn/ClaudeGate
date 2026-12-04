import { requestRaw } from "@claudegate/core/src/net/request.ts";
import type { Config } from "@claudegate/core/src/types/config.ts";

import { VERSION } from "./version.ts";

/**
 * 更新检查：问 GitHub Releases 有没有比当前更新的版本。
 *
 * 为什么放在服务端查而不是浏览器直连：
 *   面板通常在反代后面，浏览器直连 api.github.com 在国内经常不通 ——
 *   而网关自己有出口（可能还配了代理），用它去问成功率更高。
 *   浏览器侧只保留一个兜底（见前端 useUpdateCheck）。
 *
 * 出站走 core 的 requestRaw：它认 cfg.agent，会沿着配置的代理出去。
 * UPDATE_USE_PROXY=false 时用 noProxy 直连（给「代理只放行 Anthropic」的环境留个口子）。
 */

export interface UpdateResult {
  ok: boolean;
  /** 当前运行的版本 */
  current: string;
  latest: string | null;
  tag: string | null;
  url: string | null;
  publishedAt: string | null;
  notes: string | null;
  error: string | null;
  checkedAt: number;
  /** 实际用的数据源，方便排查「为什么查不到」 */
  source: { repo: string; apiBase: string; viaProxy: boolean };
  /** 这次结果是否来自进程内缓存 */
  cached: boolean;
}

function env(name: string, fallback: string): string {
  const v = process.env[name];
  return v && v.trim() ? v.trim() : fallback;
}

function numEnv(name: string, fallback: number): number {
  const n = Number(env(name, String(fallback)));
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

const REPO = env("UPDATE_REPO", "MoTeam-cn/ClaudeGate");
const API_BASE = env("UPDATE_API_BASE", "https://api.github.com").replace(/\/+$/, "");
/** 默认 6 小时：GitHub 匿名接口 60 次/小时的限额，别没事就去打 */
const CACHE_SEC = numEnv("UPDATE_CACHE_SEC", 6 * 3600);
const USE_PROXY = env("UPDATE_USE_PROXY", "true") !== "false";

let cache: { at: number; result: UpdateResult } | null = null;

/**
 * 从 tag 里抠版本号：v0.4.0 / claudegate-v1.2.3 都能取出 1.2.3。
 * 抠不出来返回 null —— 绝不瞎猜，猜错会误报「有新版本」。
 */
function normalizeVersion(v: unknown): string | null {
  const s = String(v ?? "").trim();
  if (!s) return null;
  const m = s.match(/(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)/);
  if (m) return m[1];
  const bare = s.replace(/^v/i, "");
  return /^\d+\.\d+/.test(bare) ? bare : null;
}

async function getJson(cfg: Config, url: string): Promise<{ status: number; json: any }> {
  const res = await requestRaw(url, {
    cfg,
    method: "GET",
    headers: {
      accept: "application/vnd.github+json",
      "user-agent": "claudegate/" + VERSION + " (update-check)"
    },
    timeoutMs: 10000,
    noProxy: !USE_PROXY
  });
  let json: any = null;
  try {
    json = JSON.parse(res.text);
  } catch {
    json = null;
  }
  return { status: res.status, json };
}

/** 查一次。force=true 绕过进程内缓存。 */
export async function checkUpdate(cfg: Config, force = false): Promise<UpdateResult> {
  const now = Date.now();
  if (!force && cache && now - cache.at < CACHE_SEC * 1000) {
    return { ...cache.result, cached: true, checkedAt: cache.at };
  }

  const source = { repo: REPO, apiBase: API_BASE, viaProxy: USE_PROXY && !!cfg.proxy };
  const releasesUrl = "https://github.com/" + REPO + "/releases";

  const finish = (r: Omit<UpdateResult, "current" | "checkedAt" | "cached" | "source">): UpdateResult => {
    const result: UpdateResult = { ...r, current: VERSION, checkedAt: now, source, cached: false };
    cache = { at: now, result };
    return result;
  };

  try {
    const rel = await getJson(cfg, API_BASE + "/repos/" + REPO + "/releases/latest");
    if (rel.status === 200 && rel.json) {
      return finish({
        ok: true,
        latest: normalizeVersion(rel.json.tag_name ?? rel.json.name),
        tag: rel.json.tag_name ?? null,
        url: rel.json.html_url ?? releasesUrl,
        publishedAt: rel.json.published_at ?? null,
        notes: typeof rel.json.body === "string" ? rel.json.body.slice(0, 1200) : null,
        error: null
      });
    }

    /* 没有 Release 就退一步看 tag（很多项目只打 tag 不写 Release） */
    if (rel.status === 404) {
      const tags = await getJson(cfg, API_BASE + "/repos/" + REPO + "/tags?per_page=1");
      if (tags.status === 200 && Array.isArray(tags.json) && tags.json[0]?.name) {
        return finish({
          ok: true,
          latest: normalizeVersion(tags.json[0].name),
          tag: tags.json[0].name,
          url: releasesUrl,
          publishedAt: null,
          notes: null,
          error: null
        });
      }
      /* 200 但是空数组 = 仓库干净，一个 tag 都没有。这不是错误，是还没发布过 */
      if (tags.status === 200 && Array.isArray(tags.json) && tags.json.length === 0) {
        return finish({
          ok: false, latest: null, tag: null, url: releasesUrl, publishedAt: null, notes: null,
          error: "仓库还没有任何 Release 或 Tag（当前 v" + VERSION + "）。推一个 v" + VERSION + " 的 tag 就能让更新检查有对比基准"
        });
      }
      return finish({
        ok: false, latest: null, tag: null, url: releasesUrl, publishedAt: null, notes: null,
        error: tags.status === 404
          ? "仓库私有或还没有任何 Release/Tag（公开接口看不到）。把仓库设为公开，或把 UPDATE_API_BASE 换成能透传 GitHub API 的反代"
          : "拿不到 tags：HTTP " + tags.status
      });
    }

    const msg = rel.json?.message ? String(rel.json.message) : "HTTP " + rel.status;
    return finish({
      ok: false, latest: null, tag: null, url: releasesUrl, publishedAt: null, notes: null,
      error: rel.status === 403
        ? "GitHub 接口限流（" + msg + "）。可把 UPDATE_API_BASE 换成反代前缀，或等一会儿再试"
        : "查询失败：" + msg
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return finish({
      ok: false, latest: null, tag: null, url: releasesUrl, publishedAt: null, notes: null,
      error: "连不上更新源（" + msg + "）。国内可把 UPDATE_API_BASE 换成反代前缀，例如 https://gh-proxy.com/https://api.github.com"
    });
  }
}

/** 测试用：清缓存 */
export function resetUpdateCache(): void {
  cache = null;
}
