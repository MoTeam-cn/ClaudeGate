/**
 * 请求链路的聚合与布局。
 *
 * 从最近 N 条 trace 里算出：每个 Key、每个账号的请求数 / token / 错误数，
 * 以及它们之间的流量（边）。布局是「三列固定 x + 列内居中」，
 * 行高固定，所以节点位置完全可预测，不需要力导那种东西。
 */
export interface Trace {
  at: number;
  key: string;
  account: string;
  model: string;
  status: number;
  /** 真的发到上游了吗（鉴权失败 / 本地拦截为 false） */
  forwarded?: boolean;
  tokensIn: number;
  tokensOut: number;
  ms: number;
  chain: string[];
}

export interface NodeStat {
  id: string;
  label: string;
  /** 主数字：请求数 */
  count: number;
  tokens: number;
  errors: number;
  /** 平均耗时 */
  avgMs: number;
  /** 最常用的模型（账号节点用） */
  topModel: string;
}

export interface Flow {
  id: string;
  from: string;
  to: string;
  count: number;
  errors: number;
  tokens: number;
}

export interface PlacedNode extends NodeStat {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const LAYOUT = {
  keyX: 8,
  keyW: 152,
  acctX: 262,
  acctW: 208,
  upX: 610,
  upW: 184,
  rowH: 60,
  rowGap: 14,
  padTop: 28,
  width: 802
};

function isBad(t: Trace): boolean {
  return t.status >= 400 || t.status === 0;
}

function agg(list: Trace[]): Map<string, NodeStat & { models: Map<string, number> }> {
  const m = new Map<string, NodeStat & { models: Map<string, number> }>();
  for (const t of list) {
    const label = t.key;
    if (!label) continue;
    const cur =
      m.get(label) ??
      { id: "k:" + label, label, count: 0, tokens: 0, errors: 0, avgMs: 0, topModel: "", models: new Map() };
    cur.count++;
    cur.tokens += t.tokensIn + t.tokensOut;
    cur.errors += isBad(t) ? 1 : 0;
    cur.avgMs += t.ms || 0;
    cur.models.set(t.model, (cur.models.get(t.model) ?? 0) + 1);
    m.set(label, cur);
  }
  for (const v of m.values()) {
    v.avgMs = Math.round(v.avgMs / Math.max(1, v.count));
    v.topModel = [...v.models.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
  }
  return m;
}

/** 给每个节点算位置：列内垂直居中 */
function place(stats: NodeStat[], x: number, w: number, height: number): PlacedNode[] {
  const totalH = stats.length * LAYOUT.rowH + (stats.length - 1) * LAYOUT.rowGap;
  const top = (height - totalH) / 2;
  return stats.map((s, i) => ({
    ...s,
    x,
    w,
    h: LAYOUT.rowH,
    y: top + i * (LAYOUT.rowH + LAYOUT.rowGap)
  }));
}

export interface GraphModel {
  height: number;
  keys: PlacedNode[];
  accounts: PlacedNode[];
  upstream: PlacedNode;
  edges: Flow[];
  total: { requests: number; tokens: number; errors: number; avgMs: number; okRate: number };
}

export function buildGraph(traces: Trace[], upstreamLabel: string): GraphModel {
  const keyStats = [...agg(traces).values()].sort((a, b) => b.count - a.count).slice(0, 5);
  const acctStats = [...agg(traces.map((t) => ({ ...t, key: t.account }))).values()]
    .map((a) => ({ ...a, label: a.id.slice(2) }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 6);

  const rows = Math.max(keyStats.length, acctStats.length, 1);
  const height = rows * LAYOUT.rowH + (rows - 1) * LAYOUT.rowGap + LAYOUT.padTop;

  const keys = place(keyStats, LAYOUT.keyX, LAYOUT.keyW, height);
  const accounts = place(acctStats, LAYOUT.acctX, LAYOUT.acctW, height);

  /* 边：Key → 账号 */
  const flowMap = new Map<string, Flow>();
  for (const t of traces) {
    const id = t.key + "\u0000" + t.account;
    const cur = flowMap.get(id) ?? { id, from: "k:" + t.key, to: "a:" + t.account, count: 0, errors: 0, tokens: 0 };
    cur.count++;
    cur.errors += isBad(t) ? 1 : 0;
    cur.tokens += t.tokensIn + t.tokensOut;
    flowMap.set(id, cur);
  }

  const requests = traces.length;
  const errors = traces.filter(isBad).length;
  const tokens = traces.reduce((n, t) => n + t.tokensIn + t.tokensOut, 0);
  const avgMs = Math.round(traces.reduce((n, t) => n + (t.ms || 0), 0) / Math.max(1, requests));

  const up: PlacedNode = {
    id: "u:upstream",
    label: upstreamLabel,
    count: requests,
    tokens,
    errors,
    avgMs,
    topModel: "",
    x: LAYOUT.upX,
    y: height / 2 - LAYOUT.rowH / 2,
    w: LAYOUT.upW,
    h: LAYOUT.rowH
  };

  return {
    height: Math.max(height, 120),
    keys,
    accounts,
    upstream: up,
    edges: [...flowMap.values()],
    total: {
      requests,
      tokens,
      errors,
      avgMs,
      okRate: requests ? Math.round(((requests - errors) / requests) * 100) : 0
    }
  };
}

/** 三次贝塞尔：横向进出，中间拉直 */
export function curve(x1: number, y1: number, x2: number, y2: number): string {
  const dx = Math.max(36, (x2 - x1) * 0.42);
  return "M" + x1 + " " + y1 + " C" + (x1 + dx).toFixed(1) + " " + y1 + " " + (x2 - dx).toFixed(1) + " " + y2 + " " + x2 + " " + y2;
}
