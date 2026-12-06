<script setup lang="ts">
import { computed } from "vue";

/**
 * 轻量面积图（手写 SVG，不引图表库 —— 概览只要两条曲线，echarts 800KB 不值）。
 *
 * 曲线用 Catmull-Rom 转三次贝塞尔做平滑，不是折线连点；底下铺渐变；
 * 再画四道横向网格。峰值点单独标出来，一眼能看到哪一分钟最忙。
 */
const props = withDefaults(defineProps<{
  data: number[];
  height?: number;
  color?: string;
  /** 图例文案，留空不显示 */
  label?: string;
}>(), { height: 90, color: "#4c8dff", label: "" });

const W = 600;
const PAD = 4;

const series = computed(() => (props.data.length > 1 ? props.data : [0, ...props.data, 0]));
const max = computed(() => Math.max(...series.value, 1));
const step = computed(() => W / Math.max(1, series.value.length - 1));

const points = computed(() =>
  series.value.map((v, i) => {
    const x = i * step.value;
    const y = props.height - PAD - (v / max.value) * (props.height - PAD * 2);
    return { x, y, v };
  })
);

/** Catmull-Rom → 贝塞尔，张力 0.5，视觉上既顺又不失真 */
const linePath = computed(() => {
  const p = points.value;
  if (p.length < 2) return "";
  let d = "M" + p[0]!.x.toFixed(1) + " " + p[0]!.y.toFixed(1);
  for (let i = 0; i < p.length - 1; i++) {
    const p0 = p[i - 1] ?? p[i]!;
    const p1 = p[i]!;
    const p2 = p[i + 1]!;
    const p3 = p[i + 2] ?? p2;
    const c1x = p1.x + (p2.x - p0.x) / 6;
    const c1y = p1.y + (p2.y - p0.y) / 6;
    const c2x = p2.x - (p3.x - p1.x) / 6;
    const c2y = p2.y - (p3.y - p1.y) / 6;
    d += " C" + c1x.toFixed(1) + " " + c1y.toFixed(1) + " " + c2x.toFixed(1) + " " + c2y.toFixed(1) +
      " " + p2.x.toFixed(1) + " " + p2.y.toFixed(1);
  }
  return d;
});

const areaPath = computed(() =>
  linePath.value
    ? linePath.value + " L" + W + " " + props.height + " L0 " + props.height + " Z"
    : ""
);

const peak = computed(() => points.value.reduce((a, b) => (b.v > a.v ? b : a), points.value[0]!));
const total = computed(() => props.data.reduce((n, v) => n + v, 0));
const gid = computed(() => "cg-" + props.color.replace("#", ""));
</script>

<template>
  <div class="cg-chart">
    <svg :viewBox="'0 0 ' + W + ' ' + height" preserveAspectRatio="none" class="cg-svg">
      <defs>
        <linearGradient :id="gid" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" :stop-color="color" stop-opacity="0.34" />
          <stop offset="100%" :stop-color="color" stop-opacity="0.02" />
        </linearGradient>
      </defs>

      <!-- 四道横向网格 -->
      <line
        v-for="i in 4" :key="i"
        x1="0" :x2="W"
        :y1="(height / 4) * (i - 1) + 0.5"
        :y2="(height / 4) * (i - 1) + 0.5"
        class="cg-grid"
      />

      <path :d="areaPath" :fill="'url(#' + gid + ')'" />
      <path :d="linePath" fill="none" :stroke="color" stroke-width="1.6" stroke-linejoin="round" />

      <!-- 峰值 -->
      <circle v-if="data.length > 1" :cx="peak.x" :cy="peak.y" r="3" :fill="color" class="cg-peak" />
    </svg>

    <div v-if="label" class="cg-meta">
      <span class="cg-label">{{ label }}</span>
      <span class="cg-sum">合计 {{ total.toLocaleString() }} · 峰值 {{ max.toLocaleString() }}</span>
    </div>
  </div>
</template>
