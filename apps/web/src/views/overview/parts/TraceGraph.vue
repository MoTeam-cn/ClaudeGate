<script setup lang="ts">
import { computed, ref } from "vue";

/**
 * 请求链路拓扑（key → 账号 → 上游）。
 *
 * 手写 SVG，不引图表库：要的是「拓扑 + 流向」这种定制图，echarts 的 graph
 * 也能画，但控制这种暗色发光风格和动画反而更费劲，还白搭 800KB。
 *
 * 布局：三列固定 x，行内按流量排序；连线下宽上窄的贝塞尔，线宽代表请求数；
 * 悬停任一节点会把无关的线和点压暗，注意力只在一条链路上。
 */
export interface Trace {
  at: number;
  key: string;
  account: string;
  model: string;
  status: number;
  tokensIn: number;
  tokensOut: number;
  ms: number;
  chain: string[];
}

const props = defineProps<{ traces: Trace[]; upstream?: string }>();

const ROW = 46;
const GAP = 16;
const NODE_H = 46;
const COL_K = { x: 16, w: 150 };
const COL_A = { x: 300, w: 190 };
const COL_U = { x: 626, w: 168 };

interface Node {
  id: string;
  label: string;
  sub: string;
  x: number;
  y: number;
  w: number;
  count: number;
  errors: number;
  tokens: number;
}

const hover = ref<string>("");

/** 统计：先按 key、再按账号聚合 */
const stats = computed(() => {
  const keys = new Map<string, { count: number; errors: number; tokens: number }>();
  const accts = new Map<string, { count: number; errors: number; tokens: number }>();
  const flows = new Map<string, { key: string; account: string; count: number; errors: number }>();

  for (const t of props.traces) {
    const bad = t.status >= 400 || t.status === 0;
    const tok = t.tokensIn + t.tokensOut;
    const k = keys.get(t.key) ?? { count: 0, errors: 0, tokens: 0 };
    k.count++;
    k.errors += bad ? 1 : 0;
    k.tokens += tok;
    keys.set(t.key, k);

    const a = accts.get(t.account) ?? { count: 0, errors: 0, tokens: 0 };
    a.count++;
    a.errors += bad ? 1 : 0;
    a.tokens += tok;
    accts.set(t.account, a);

    const fid = t.key + "\u0000" + t.account;
    const f = flows.get(fid) ?? { key: t.key, account: t.account, count: 0, errors: 0 };
    f.count++;
    f.errors += bad ? 1 : 0;
    flows.set(fid, f);
  }
  return { keys, accts, flows };
});

const topKeys = computed(() => [...stats.value.keys.entries()].sort((a, b) => b[1].count - a[1].count).slice(0, 6));
const topAccts = computed(() => [...stats.value.accts.entries()].sort((a, b) => b[1].count - a[1].count).slice(0, 8));

const rows = computed(() => Math.max(topKeys.value.length, topAccts.value.length, 1));
const height = computed(() => rows.value * (ROW + GAP) + 30);
const width = 810;

function columnY(index: number, total: number, colRows: number): number {
  /* 每列在整体高度里居中 */
  const totalH = colRows * (ROW + GAP) - GAP;
  const offset = (height.value - 30 - totalH) / 2 + 10;
  void total;
  return offset + index * (ROW + GAP);
}

const keyNodes = computed<Node[]>(() =>
  topKeys.value.map(([name, s], i) => ({
    id: "k:" + name,
    label: name,
    sub: s.count + " 次 · " + s.tokens.toLocaleString() + " tok",
    x: COL_K.x,
    y: columnY(i, topKeys.value.length, topKeys.value.length),
    w: COL_K.w,
    count: s.count,
    errors: s.errors,
    tokens: s.tokens
  }))
);

const acctNodes = computed<Node[]>(() =>
  topAccts.value.map(([name, s], i) => ({
    id: "a:" + name,
    label: name,
    sub: s.count + " 次 · " + fmtTok(s.tokens),
    x: COL_A.x,
    y: columnY(i, topAccts.value.length, topAccts.value.length),
    w: COL_A.w,
    count: s.count,
    errors: s.errors,
    tokens: s.tokens
  }))
);

const upNode = computed<Node>(() => {
  const total = props.traces.length;
  const tokens = props.traces.reduce((n, t) => n + t.tokensIn + t.tokensOut, 0);
  return {
    id: "u:upstream",
    label: "上游 Anthropic",
    sub: total + " 次 · " + fmtTok(tokens),
    x: COL_U.x,
    y: height.value / 2 - 40,
    w: COL_U.w,
    count: total,
    errors: 0,
    tokens
  };
});

function fmtTok(n: number): string {
  if (n >= 1e6) return (n / 1e6).toFixed(1) + "M tok";
  if (n >= 1e3) return (n / 1e3).toFixed(1) + "k tok";
  return n + " tok";
}

interface Edge {
  id: string;
  d: string;
  count: number;
  bad: number;
  from: string;
  to: string;
}

/** 三次贝塞尔：横向出、横向进，中间拉直，像拓扑图那种「束线」 */
function curve(x1: number, y1: number, x2: number, y2: number): string {
  const dx = Math.max(40, (x2 - x1) * 0.45);
  return "M" + x1 + " " + y1 + " C" + (x1 + dx) + " " + y1 + " " + (x2 - dx) + " " + y2 + " " + x2 + " " + y2;
}

const keyEdges = computed<Edge[]>(() => {
  const out: Edge[] = [];
  for (const [fid, f] of stats.value.flows) {
    const kn = keyNodes.value.find((n) => n.label === f.key);
    const an = acctNodes.value.find((n) => n.label === f.account);
    if (!kn || !an) continue;
    out.push({
      id: fid,
      from: kn.id,
      to: an.id,
      count: f.count,
      bad: f.errors,
      d: curve(kn.x + kn.w, kn.y + NODE_H / 2, an.x, an.y + NODE_H / 2)
    });
  }
  return out;
});

const acctEdges = computed<Edge[]>(() =>
  acctNodes.value.map((n) => ({
    id: "e:" + n.id,
    from: n.id,
    to: upNode.value.id,
    count: n.count,
    bad: n.errors,
    d: curve(n.x + n.w, n.y + NODE_H / 2, upNode.value.x, upNode.value.y + NODE_H / 2)
  }))
);

const allEdges = computed(() => [...keyEdges.value, ...acctEdges.value]);

function isDim(id: string): boolean {
  if (!hover.value) return false;
  if (hover.value === id) return false;
  /* 悬停某个节点：只有和它直连的线/点保持亮 */
  const linked = allEdges.value.some(
    (e) => (e.from === hover.value && e.to === id) || (e.to === hover.value && e.from === id)
  );
  return !linked;
}

function edgeDim(e: Edge): boolean {
  if (!hover.value) return false;
  return e.from !== hover.value && e.to !== hover.value;
}

function strokeW(count: number): number {
  return Math.min(4.2, 1 + Math.log2(count + 1) * 0.9);
}

const guardChain = computed(() => {
  const set = new Set<string>();
  for (const t of props.traces) for (const c of t.chain) set.add(c);
  return [...set];
});
</script>

<template>
  <div class="tg-wrap">
    <div v-if="!traces.length" class="tg-empty dim">暂无请求 —— 有流量后这里会实时长出拓扑</div>
    <svg v-else :viewBox="'0 0 ' + width + ' ' + height" class="tg-svg">
      <defs>
        <linearGradient id="tgFlow" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stop-color="#4c8dff" stop-opacity="0.15" />
          <stop offset="50%" stop-color="#6ad0ff" stop-opacity="0.85" />
          <stop offset="100%" stop-color="#22a06b" stop-opacity="0.35" />
        </linearGradient>
        <filter id="tgGlow" x="-50%" y="-50%" width="200%" height="200%">
          <feGaussianBlur stdDeviation="3" result="b" />
          <feMerge><feMergeNode in="b" /><feMergeNode in="SourceGraphic" /></feMerge>
        </filter>
      </defs>

      <!-- 列标题 -->
      <text :x="COL_K.x" y="10" class="tg-cap">API Key</text>
      <text :x="COL_A.x" y="10" class="tg-cap">账号</text>
      <text :x="COL_U.x" y="10" class="tg-cap">上游</text>

      <!-- 连线 -->
      <g>
        <path
          v-for="e in allEdges"
          :key="e.id"
          :d="e.d"
          class="tg-edge"
          :class="{ dim: edgeDim(e), bad: e.bad > 0 && e.bad === e.count }"
          :stroke-width="strokeW(e.count)"
        />
      </g>

      <!-- Key 节点 -->
      <g
        v-for="n in keyNodes" :key="n.id"
        :class="['tg-node', { dim: isDim(n.id), active: hover === n.id }]"
        @mouseenter="hover = n.id" @mouseleave="hover = ''"
      >
        <rect :x="n.x" :y="n.y" :width="n.w" :height="NODE_H" rx="9" class="tg-box kind-key" />
        <text :x="n.x + 12" :y="n.y + 19" class="tg-label">{{ n.label }}</text>
        <text :x="n.x + 12" :y="n.y + 34" class="tg-sub">{{ n.sub }}</text>
      </g>

      <!-- 账号节点 -->
      <g
        v-for="n in acctNodes" :key="n.id"
        :class="['tg-node', { dim: isDim(n.id), active: hover === n.id }]"
        @mouseenter="hover = n.id" @mouseleave="hover = ''"
      >
        <rect :x="n.x" :y="n.y" :width="n.w" :height="NODE_H" rx="9" class="tg-box kind-acct" />
        <text :x="n.x + 12" :y="n.y + 19" class="tg-label">{{ n.label }}</text>
        <text :x="n.x + 12" :y="n.y + 34" class="tg-sub">{{ n.sub }}</text>
        <circle
          v-if="n.errors" :cx="n.x + n.w - 13" :cy="n.y + 15" r="4"
          class="tg-dot-bad"
        />
      </g>

      <!-- 上游节点 -->
      <g
        :class="['tg-node', { dim: isDim(upNode.id), active: hover === upNode.id }]"
        @mouseenter="hover = upNode.id" @mouseleave="hover = ''"
      >
        <rect :x="upNode.x" :y="upNode.y" :width="upNode.w" :height="NODE_H" rx="9" class="tg-box kind-up" />
        <text :x="upNode.x + 12" :y="upNode.y + 19" class="tg-label">{{ upNode.label }}</text>
        <text :x="upNode.x + 12" :y="upNode.y + 34" class="tg-sub">{{ upNode.sub }}</text>
      </g>
    </svg>

    <div class="tg-legend">
      <span class="tg-key"><i class="lg-box kind-key" />API Key</span>
      <span class="tg-key"><i class="lg-box kind-acct" />账号</span>
      <span class="tg-key"><i class="lg-box kind-up" />上游</span>
      <span class="tg-key"><i class="lg-line" />请求流向（线宽 = 请求数）</span>
      <span class="tg-key"><i class="lg-bad" />有失败</span>
      <span v-if="guardChain.length" class="tg-key dim">经过：{{ guardChain.join(" · ") }}</span>
    </div>
  </div>
</template>
