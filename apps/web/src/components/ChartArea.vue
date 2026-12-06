<script setup lang="ts">
import { computed } from "vue";

/**
 * 轻量面积图（手写 SVG，不引图表库 —— 概览只有曲线需求，echarts 800KB 不值）。
 * data 为从旧到新的数值序列；自动归一化，峰谷一目了然。
 */
const props = withDefaults(defineProps<{
  data: number[];
  height?: number;
  color?: string;
}>(), { height: 120, color: "#4c8dff" });

const W = 600;

const path = computed(() => {
  const d = props.data.length > 1 ? props.data : [0, ...props.data];
  const max = Math.max(...d, 1);
  const step = W / (d.length - 1);
  const pts = d.map((v, i) => [i * step, props.height - (v / max) * (props.height - 6) - 2] as const);
  const line = pts.map(([x, y], i) => (i === 0 ? "M" : "L") + x.toFixed(1) + " " + y.toFixed(1)).join(" ");
  return { line, area: line + " L" + W + " " + props.height + " L0 " + props.height + " Z" };
});

const peak = computed(() => Math.max(...props.data, 0));
</script>

<template>
  <svg :viewBox="'0 0 ' + W + ' ' + height" preserveAspectRatio="none" style="width: 100%; display: block;">
    <path :d="path.area" :fill="color" opacity="0.12" />
    <path :d="path.line" fill="none" :stroke="color" stroke-width="1.5" />
  </svg>
</template>
