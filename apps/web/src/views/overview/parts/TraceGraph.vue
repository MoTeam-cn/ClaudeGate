<script setup lang="ts">
import { computed, ref } from "vue";
import { useI18n } from "vue-i18n";

import { buildGraph, curve, LAYOUT, type PlacedNode } from "./trace-model";
import type { Trace } from "./trace-model";

/**
 * 请求链路拓扑（Key → 账号 → 上游）。
 *
 * 手写 SVG：要的是拓扑 + 流向，echarts 的 graph 也能画，但控这种暗色发光
 * 风格反而更费劲。节点做成小卡片（左色条 + 名称 + 三个指标），
 * 边宽 = 流量，边色 = 成功率，悬停压暗无关部分并在右侧给一段读数。
 */
const props = defineProps<{ traces: Trace[]; upstream?: string }>();
const { t } = useI18n();

const hover = ref<string>("");

const g = computed(() => buildGraph(props.traces, shortHost(props.upstream)));

function shortHost(url?: string): string {
  if (!url) return "上游";
  try {
    return new URL(url).host;
  } catch {
    return url.replace(/^https?:\/\//, "");
  }
}

/** 节点右边缘中点 → 账号左边缘中点 */
const keyEdges = computed(() =>
  g.value.edges
    .map((e) => {
      const a = g.value.keys.find((n) => n.id === e.from);
      const b = g.value.accounts.find((n) => n.id === e.to);
      if (!a || !b) return null;
      return {
        ...e,
        d: curve(a.x + a.w, a.y + a.h / 2, b.x, b.y + b.h / 2),
        bad: e.errors > 0 && e.errors === e.count
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null)
);

const acctEdges = computed(() =>
  g.value.accounts.map((n) => ({
    id: "u" + n.id,
    from: n.id,
    to: g.value.upstream.id,
    d: curve(n.x + n.w, n.y + n.h / 2, g.value.upstream.x, g.value.upstream.y + g.value.upstream.h / 2),
    count: n.count,
    errors: n.errors,
    bad: n.errors > 0 && n.errors === n.count
  }))
);

const allEdges = computed(() => [...keyEdges.value, ...acctEdges.value]);

function dimNode(id: string): boolean {
  if (!hover.value) return false;
  if (id === hover.value) return false;
  return !allEdges.value.some(
    (e) => (e.from === hover.value && e.to === id) || (e.to === hover.value && e.from === id)
  );
}

function dimEdge(e: { from: string; to: string }): boolean {
  return !!hover.value && e.from !== hover.value && e.to !== hover.value;
}

const width = LAYOUT.width;
const nodeOf = (id: string): PlacedNode | undefined =>
  [...g.value.keys, ...g.value.accounts, g.value.upstream].find((n) => n.id === id);
const hoverInfo = computed(() => (hover.value ? nodeOf(hover.value) ?? null : null));

function tok(n: number): string {
  if (n >= 1e6) return (n / 1e6).toFixed(1) + "M";
  if (n >= 1e3) return (n / 1e3).toFixed(1) + "k";
  return String(n);
}

/** 边宽：对数压缩，1 次也别细成看不见 */
function ew(count: number): number {
  return Math.min(4.5, 1 + Math.log2(count + 1) * 0.85);
}

/** 边的颜色按错误率：全错红、部分错黄、全好绿 */
function edgeTone(e: { count: number; errors: number }): string {
  if (!e.count) return "#4c8dff";
  const rate = e.errors / e.count;
  if (rate >= 0.5) return "#e88080";
  if (rate > 0) return "#d99a1b";
  return "#22a06b";
}
</script>

<template>
  <div class="tg-wrap">
    <div v-if="!traces.length" class="tg-empty dim">{{ t("overview.traceEmpty") }}</div>

    <template v-else>
      <!-- 顶部汇总 -->
      <div class="tg-sum">
        <span>{{ t("overview.traceRequests") }} <b>{{ g.total.requests }}</b></span>
        <span>{{ t("overview.traceOkRate") }} <b :class="{ bad: g.total.okRate < 90 }">{{ g.total.okRate }}%</b></span>
        <span>{{ t("overview.traceTokens") }} <b>{{ tok(g.total.tokens) }}</b></span>
        <span>{{ t("overview.traceAvg") }} <b>{{ g.total.avgMs }}ms</b></span>
        <span v-if="hoverInfo" class="tg-hover-info">
          {{ hoverInfo.label }} · {{ hoverInfo.count }} {{ t("overview.traceTimes") }} ·
          {{ hoverInfo.errors }} {{ t("overview.traceErr") }} · {{ hoverInfo.avgMs }}ms
        </span>
      </div>

      <svg :viewBox="'0 0 ' + width + ' ' + g.height" class="tg-svg">
        <defs>
          <filter id="tgGlow" x="-50%" y="-50%" width="200%" height="200%">
            <feGaussianBlur stdDeviation="2.6" result="b" />
            <feMerge><feMergeNode in="b" /><feMergeNode in="SourceGraphic" /></feMerge>
          </filter>
        </defs>

        <text :x="LAYOUT.keyX" y="12" class="tg-cap">{{ t("overview.traceColKey") }}</text>
        <text :x="LAYOUT.acctX" y="12" class="tg-cap">{{ t("overview.traceColAccount") }}</text>
        <text :x="LAYOUT.upX" y="12" class="tg-cap">{{ t("overview.traceColUp") }}</text>

        <!-- 边 -->
        <g>
          <path
            v-for="e in allEdges" :key="e.id" :d="e.d"
            class="tg-edge"
            :class="{ dim: dimEdge(e) }"
            :stroke="edgeTone(e)"
            :stroke-width="ew(e.count)"
          />
        </g>

        <!-- 节点：Key 与账号 -->
        <g
          v-for="n in [...g.keys, ...g.accounts]" :key="n.id"
          :class="['tg-node', { dim: dimNode(n.id), active: hover === n.id }]"
          @mouseenter="hover = n.id" @mouseleave="hover = ''"
        >
          <rect :x="n.x" :y="n.y" :width="n.w" :height="n.h" rx="8" class="tg-box"
            :class="n.id.startsWith('k:') ? 'kind-key' : 'kind-acct'" />
          <rect :x="n.x" :y="n.y + 8" :width="2.5" :height="n.h - 16" rx="1.5"
            :fill="n.errors === n.count && n.count > 0 ? '#e88080' : n.errors ? '#d99a1b' : '#22a06b'" />
          <text :x="n.x + 14" :y="n.y + 20" class="tg-label">{{ n.label }}</text>
          <text :x="n.x + 14" :y="n.y + 36" class="tg-sub">
            {{ n.count }} 次 · {{ tok(n.tokens) }} tok
          </text>
          <text :x="n.x + 14" :y="n.y + 50" class="tg-sub">
            {{ n.avgMs }}ms<span v-if="n.errors" class="tg-err"> · {{ n.errors }} 错</span>
          </text>
        </g>

        <!-- 上游 -->
        <g
          :class="['tg-node', { dim: dimNode(g.upstream.id), active: hover === g.upstream.id }]"
          @mouseenter="hover = g.upstream.id" @mouseleave="hover = ''"
        >
          <rect :x="g.upstream.x" :y="g.upstream.y" :width="g.upstream.w" :height="g.upstream.h" rx="8" class="tg-box kind-up" />
          <text :x="g.upstream.x + 14" :y="g.upstream.y + 20" class="tg-label">{{ g.upstream.label }}</text>
          <text :x="g.upstream.x + 14" :y="g.upstream.y + 36" class="tg-sub">
            {{ g.upstream.count }} 次 · {{ tok(g.upstream.tokens) }} tok
          </text>
          <text :x="g.upstream.x + 14" :y="g.upstream.y + 50" class="tg-sub">{{ g.upstream.avgMs }}ms</text>
        </g>
      </svg>

      <div class="tg-legend">
        <span class="tg-key"><i class="lg-line" style="border-color: #22a06b" />{{ t("overview.traceLegendOk") }}</span>
        <span class="tg-key"><i class="lg-line" style="border-color: #d99a1b" />{{ t("overview.traceLegendWarn") }}</span>
        <span class="tg-key"><i class="lg-line" style="border-color: #e88080" />{{ t("overview.traceLegendBad") }}</span>
        <span class="tg-key dim">{{ t("overview.traceLegendWidth") }}</span>
      </div>
    </template>
  </div>
</template>
