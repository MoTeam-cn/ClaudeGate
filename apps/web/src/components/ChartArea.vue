<script setup lang="ts">
import { computed, ref } from "vue";

/**
 * 面积图（手写 SVG，不引图表库）。
 *
 * 鼠标移上去出十字准星：竖线定位到最近的点、横线标出该点的值，
 * 右上角给一个读数（值 + 时间）。只看不碰的话它是一条平滑的曲线，
 * 要读数的时候才变成坐标纸。
 */
const props = withDefaults(defineProps<{
  data: number[];
  /** 与 data 等长的时间戳（毫秒），给准星读数用 */
  times?: number[];
  height?: number;
  color?: string;
  label?: string;
  /** 读数单位后缀 */
  unit?: string;
}>(), { height: 90, color: "#4c8dff", label: "", unit: "", times: () => [] });

const W = 600;
const PAD = 6;

const series = computed(() => (props.data.length > 1 ? props.data : [0, ...props.data, 0]));
const max = computed(() => Math.max(...series.value, 1));
const step = computed(() => W / Math.max(1, series.value.length - 1));

const points = computed(() =>
  series.value.map((v, i) => ({
    x: i * step.value,
    y: props.height - PAD - (v / max.value) * (props.height - PAD * 2),
    v,
    i
  }))
);

/** Catmull-Rom → 三次贝塞尔：顺滑但不过冲 */
const linePath = computed(() => {
  const p = points.value;
  if (p.length < 2) return "";
  let d = "M" + p[0]!.x.toFixed(1) + " " + p[0]!.y.toFixed(1);
  for (let i = 0; i < p.length - 1; i++) {
    const p0 = p[i - 1] ?? p[i]!;
    const p1 = p[i]!;
    const p2 = p[i + 1]!;
    const p3 = p[i + 2] ?? p2;
    d +=
      " C" + (p1.x + (p2.x - p0.x) / 6).toFixed(1) + " " + (p1.y + (p2.y - p0.y) / 6).toFixed(1) +
      " " + (p2.x - (p3.x - p1.x) / 6).toFixed(1) + " " + (p2.y - (p3.y - p1.y) / 6).toFixed(1) +
      " " + p2.x.toFixed(1) + " " + p2.y.toFixed(1);
  }
  return d;
});

const areaPath = computed(() =>
  linePath.value ? linePath.value + " L" + W + " " + props.height + " L0 " + props.height + " Z" : ""
);

/* ===== 准星 ===== */
const box = ref<{ left: number; width: number } | null>(null);
const hoverIdx = ref<number | null>(null);

function onMove(e: MouseEvent): void {
  const el = e.currentTarget as SVGElement;
  const r = el.getBoundingClientRect();
  box.value = { left: r.left, width: r.width };
  const ratio = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
  const raw = ratio * (series.value.length - 1);
  hoverIdx.value = Math.round(raw);
}

function onLeave(): void {
  hoverIdx.value = null;
}

const hover = computed(() => {
  const i = hoverIdx.value;
  if (i === null) return null;
  const p = points.value[i];
  if (!p) return null;
  const t = props.times[i];
  const at = t ? new Date(t) : null;
  const clock = at
    ? String(at.getHours()).padStart(2, "0") + ":" + String(at.getMinutes()).padStart(2, "0")
    : "";
  return { ...p, clock };
});

/** 读数框贴着点走，靠右时翻到左边，别被裁掉 */
const tipX = computed(() => {
  const h = hover.value;
  if (!h) return 0;
  return h.x > W * 0.62 ? h.x - 8 : h.x + 8;
});
const tipAnchor = computed(() => (hover.value && hover.value.x > W * 0.62 ? "end" : "start"));

const peak = computed(() => points.value.reduce((a, b) => (b.v > a.v ? b : a), points.value[0]!));
const total = computed(() => props.data.reduce((n, v) => n + v, 0));
const gid = computed(() => "cg-" + props.color.replace("#", ""));

function fmt(n: number): string {
  return n.toLocaleString() + (props.unit ? props.unit : "");
}
</script>

<template>
  <div class="cg-chart">
    <svg
      :viewBox="'0 0 ' + W + ' ' + height"
      preserveAspectRatio="none"
      class="cg-svg"
      @mousemove="onMove"
      @mouseleave="onLeave"
    >
      <defs>
        <linearGradient :id="gid" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" :stop-color="color" stop-opacity="0.34" />
          <stop offset="100%" :stop-color="color" stop-opacity="0.02" />
        </linearGradient>
      </defs>

      <line
        v-for="i in 4" :key="i"
        x1="0" :x2="W"
        :y1="(height / 4) * (i - 1) + 0.5"
        :y2="(height / 4) * (i - 1) + 0.5"
        class="cg-grid"
      />

      <path :d="areaPath" :fill="'url(#' + gid + ')'" />
      <path :d="linePath" fill="none" :stroke="color" stroke-width="1.6" stroke-linejoin="round" />

      <circle v-if="data.length > 1" :cx="peak.x" :cy="peak.y" r="3" :fill="color" class="cg-peak" />

      <!-- 十字准星 -->
      <template v-if="hover">
        <line :x1="hover.x" :x2="hover.x" y1="0" :y2="height" class="cg-cross" />
        <line x1="0" :x2="W" :y1="hover.y" :y2="hover.y" class="cg-cross cg-cross-h" />
        <circle :cx="hover.x" :cy="hover.y" r="4" :fill="color" class="cg-dot" />
        <text
          :x="tipX" :y="Math.max(12, hover.y - 10)"
          :text-anchor="tipAnchor"
          class="cg-tip"
        >{{ fmt(hover.v) }}<tspan v-if="hover.clock" class="cg-tip-t"> · {{ hover.clock }}</tspan></text>
      </template>
    </svg>

    <div v-if="label" class="cg-meta">
      <span class="cg-label">{{ label }}</span>
      <span class="cg-sum">合计 {{ fmt(total) }} · 峰值 {{ fmt(max) }}</span>
    </div>
  </div>
</template>
