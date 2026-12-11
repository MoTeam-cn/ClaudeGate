/**
 * 出口自检：直接问 Anthropic 自己的 Cloudflare「你看到我从哪来」。
 *
 * 为什么不再用 ipinfo 那类第三方回显：它们只说明「我能上网」，不说明**上游看到的是谁**。
 * Anthropic 全站套在 Cloudflare 后面，每个域名都带 /cdn-cgi/trace —— 一次 GET 就拿到
 * 你这条连接在边缘上的真实视角：ip / 地区 / 边缘机房 / TLS 版本 / SNI / 是否 WARP。
 * 这是唯一能证明「流量确实从预期出口到 Anthropic」的办法（codex 反代也是这么判的）。
 *
 * 判据（从强到弱）：
 *   1. 带代理与不带代理看到的 IP 相同   -> 代理没生效，实际是直连出去的 -> fatal
 *   2. 出口地区落在高风险地区            -> fatal
 *   3. 走了 WARP                         -> warn（会改 TLS/出口行为）
 *   4. 出口 IP 与上次不同                -> warn（上游看到「同一台机器换 IP」正是风控关注的）
 *   5. 拿不到 trace                      -> unknown（不能因为查不出来就拦着不让跑）
 */
import { requestRaw } from "#core/net/request";
import { describeProxy } from "#core/net/proxy";
import type { Config } from "#core/types";

export interface EgressProbe {
  ok: boolean;
  ip: string | null;
  /** Cloudflare 判定的国家/地区码，如 US / JP / HK */
  loc: string | null;
  /** 落地边缘机房，如 LAX / NRT */
  colo: string | null;
  /** TLS 版本，如 TLSv1.3 */
  tls: string | null;
  /** 边缘收到的 SNI */
  sni: string | null;
  /** Cloudflare WARP 是否开启（on/off） */
  warp: string | null;
  ms: number;
  error: string | null;
}

export type EgressVerdict = "ok" | "warn" | "fatal" | "unknown";

export interface EgressCheck {
  /** 是否拿到了能下结论的数据 */
  conclusive: boolean;
  /** 代理配了但没生效 */
  proxyIgnored: boolean;
  proxyConfigured: boolean;
  proxy: string | null;
  url: string;
  /** 不带代理那一次（内网机器常常直接失败，属正常） */
  direct: EgressProbe;
  /** 带代理那一次 —— 这就是 Anthropic 实际看到的 */
  proxied: EgressProbe;
  verdict: EgressVerdict;
  /** 逐条风险，面板直接列 */
  issues: string[];
  summary: string;
  at: number;
}

/** 高风险地区默认表；要用别的口径就设 EGRESS_RISKY_REGIONS */
const DEFAULT_RISKY = ["CN", "RU", "IR", "KP", "SY", "CU"];

/** 该设哪个环境变量 —— 报错文案与文档共用一份 */
export const PROXY_ENV_HINT =
  "UPSTREAM_PROXY（也认 ALL_PROXY / HTTPS_PROXY / HTTP_PROXY / SOCKS5_PROXY）";

/** cdn-cgi/trace 返回的是 key=value 每行一条 */
export function parseTrace(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const i = line.indexOf("=");
    if (i <= 0) continue;
    const k = line.slice(0, i).trim();
    const v = line.slice(i + 1).trim();
    if (k) out[k] = v;
  }
  return out;
}

function emptyProbe(error: string, ms = 0): EgressProbe {
  return { ok: false, ip: null, loc: null, colo: null, tls: null, sni: null, warp: null, ms, error };
}

async function probe(cfg: Config, url: string, noProxy: boolean, timeoutMs: number): Promise<EgressProbe> {
  const t0 = Date.now();
  try {
    const res = await requestRaw(url, {
      cfg,
      method: "GET",
      noProxy,
      headers: { accept: "text/plain, */*" },
      timeoutMs
    });
    if (!res.ok) return emptyProbe("HTTP " + res.status + " " + res.text.slice(0, 120), Date.now() - t0);
    const t = parseTrace(res.text);
    if (!t.ip) return emptyProbe("响应里没有 ip 字段（可能不是 Cloudflare 的 trace）：" + res.text.slice(0, 120), Date.now() - t0);
    return {
      ok: true,
      ip: t.ip,
      loc: t.loc ?? null,
      colo: t.colo ?? null,
      tls: t.tls ?? null,
      sni: t.sni ?? null,
      warp: t.warp ?? null,
      ms: Date.now() - t0,
      error: null
    };
  } catch (e) {
    return emptyProbe(e instanceof Error ? e.message : String(e), Date.now() - t0);
  }
}

/**
 * 跑一次出口自检。两条请求并发，最坏也就是一个 timeout。
 * lastIp 是上次记录到的出口（用于发现 IP 漂移），没有就传 null。
 */
export async function checkEgress(cfg: Config, timeoutMs = 8000, lastIp: string | null = null): Promise<EgressCheck> {
  const url = cfg.ipCheckUrl;
  const proxyConfigured = !!cfg.proxy;
  const proxy = cfg.proxy ? describeProxy(cfg.proxy) : null;

  const [proxied, direct] = await Promise.all([
    cfg.proxy ? probe(cfg, url, false, timeoutMs) : Promise.resolve(emptyProbe("没有配置出站代理")),
    probe(cfg, url, true, timeoutMs)
  ]);

  const base = {
    proxyConfigured,
    proxy,
    url,
    direct,
    proxied,
    at: Math.floor(Date.now() / 1000)
  };

  /*
   * 「Anthropic 看到的是谁」= 有代理且探通了就用代理那次；否则用直连那次。
   * 没配代理不代表查不了 —— 恰恰相反，这种情况最需要看清楚（直连出去的就是真实出口）。
   */
  const observed = proxied.ok ? proxied : direct;

  if (!observed.ok) {
    return {
      ...base,
      conclusive: false,
      proxyIgnored: false,
      verdict: "unknown",
      issues: ["拿不到 Anthropic 侧的出口视角：" + (observed.error ?? "未知")],
      summary:
        "无法判定：问不到 Anthropic 的 " + url + "（" + (observed.error ?? "未知") + "）。" +
        (proxyConfigured ? "配置的代理是 " + proxy + "。" : "而且没配出站代理，流量是直连出去的。")
    };
  }

  const issues: string[] = [];
  let verdict: EgressVerdict = "ok";

  const proxyIgnored = !!(direct.ok && proxied.ip && direct.ip === proxied.ip);
  if (proxyIgnored) {
    verdict = "fatal";
    issues.push("代理没生效：带与不带代理看到的都是 " + proxied.ip + "，请求实际直连出去了");
  }

  const risky = (process.env.EGRESS_RISKY_REGIONS ?? DEFAULT_RISKY.join(","))
    .split(/[,\s]+/)
    .map((x) => x.trim().toUpperCase())
    .filter(Boolean);
  if (observed.loc && risky.includes(observed.loc.toUpperCase())) {
    verdict = "fatal";
    issues.push("出口地区是 " + observed.loc + "，属于高风险地区（EGRESS_RISKY_REGIONS 可改这张表）");
  }

  if (!proxyConfigured) {
    if (verdict === "ok") verdict = "warn";
    issues.push("没有配置出站代理，流量是直连出去的 —— 上面这个 IP 就是本机真实出口");
  }

  if (observed.warp === "on") {
    if (verdict === "ok") verdict = "warn";
    issues.push("出口走了 Cloudflare WARP —— 它会改变 TLS 与出口行为，指纹上和家用宽带不是一回事");
  }

  if (lastIp && observed.ip && lastIp !== observed.ip) {
    if (verdict === "ok") verdict = "warn";
    issues.push("出口 IP 变了：" + lastIp + " → " + observed.ip + "（同一台机器频繁换 IP 正是上游会盯的行为）");
  }

  const where =
    (observed.ip ?? "?") +
    (observed.loc ? " · " + observed.loc : "") +
    (observed.colo ? " · " + observed.colo : "") +
    (observed.tls ? " · " + observed.tls : "");

  const summary =
    verdict === "ok"
      ? "出口正常：Anthropic 看到 " + where + (proxyConfigured ? "（经代理 " + proxy + "）" : "（直连）")
      : issues.join("；") + "。当前出口 " + where;

  return {
    ...base,
    conclusive: true,
    proxyIgnored,
    verdict,
    issues,
    summary
  };
}
