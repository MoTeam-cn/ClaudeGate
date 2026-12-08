<script setup lang="ts">
import { computed, ref } from "vue";

/**
 * 环形占比图（手写 SVG）。
 *
 * 比进度条直观：一眼能看出哪块占大头。鼠标悬停把扇区往外推一点并高亮图例，
 * 中间显示总数。
 */
export interface Slice {
  label: string;
  value: number;
  color: string;
}

const props = withDefaults(defineProps<{
  items: Slice[];
  /** 中间那行小字 */
  caption?: string;
  size?: number;
}>(), { caption: "", size: 132 });

const hover = ref<string>("");

const total = computed(() => props.items.reduce((n, i) => n + i.value, 0) || 1);
const R = 52;
const r = 34;
const C = 2 * Math.PI * ((R + r) / 2);

/** 每段的 dash 长度与偏移：环形靠 stroke-dasharray 拼出来 */
const arcs = computed(() => {
  let acc = 0;
  return props.items.map((it) => {
    const frac = it.value / total.value;
    const len = frac * C;
    const arc = { ...it, len, offset: -acc * C, pct: Math.round(frac * 100) };
    acc += frac;
    return arc;
  });
});

const hoveredItem = computed(() => arcs.value.find((i) => i.label === hover.value) ?? null);

function fmt(n: number): string {
  if (n >= 1e6) return (n / 1e6).toFixed(1) + "M";
  if (n >= 1e3) return (n / 1e3).toFixed(1) + "k";
  return String(n);
}
</script>

<template>
  <div class="pie-wrap">
    <svg :viewBox="'0 0 132 132'" :style="{ width: size + 'px', height: size + 'px' }" class="pie-svg">
      <circle cx="66" cy="66" :r="(R + r) / 2" class="pie-track" :stroke-width="R - r" />
      <circle
        v-for="a in arcs" :key="a.label"
        cx="66" cy="66" :r="(R + r) / 2"
        class="pie-arc"
        :class="{ on: hover === a.label, dim: hover && hover !== a.label }"
        :stroke="a.color"
        :stroke-width="hover === a.label ? R - r + 4 : R - r"
        :stroke-dasharray="a.len + ' ' + (C - a.len)"
        :stroke-dashoffset="a.offset"
        @mouseenter="hover = a.label"
        @mouseleave="hover = ''"
      />
      <text x="66" y="63" class="pie-center-v">{{ fmt(hoveredItem ? hoveredItem.value : total) }}</text>
      <text x="66" y="79" class="pie-center-k">
        {{ hoveredItem ? hoveredItem.pct + "%" : caption }}
      </text>
    </svg>

    <ul class="pie-legend">
      <li
        v-for="a in arcs" :key="a.label"
        :class="{ on: hover === a.label }"
        @mouseenter="hover = a.label"
        @mouseleave="hover = ''"
      >
        <i :style="{ background: a.color }" />
        <span class="pie-label">{{ a.label }}</span>
        <span class="pie-val">{{ a.value }}</span>
        <span class="pie-pct">{{ a.pct }}%</span>
      </li>
    </ul>
  </div>
</template>
