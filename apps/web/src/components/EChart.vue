<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";

import * as echarts from "echarts/core";
import { LineChart, PieChart, SankeyChart } from "echarts/charts";
import {
  GridComponent,
  LegendComponent,
  TooltipComponent,
  DatasetComponent
} from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";
import type { EChartsOption } from "echarts";

/**
 * ECharts 薄包装。
 *
 * 只注册用得到的图表与组件（line / pie / sankey + tooltip / legend / grid），
 * 整包引入会把 1MB 的编辑器、地图、WebGL 全都拖进来。
 *
 * 自绘 SVG 的版本我们试过了：轴刻度、准星、tooltip、响应式重排全都要自己写，
 * 写完还是不如人家默认的好看 —— 这块不值得自己造。
 */
echarts.use([LineChart, PieChart, SankeyChart, GridComponent, LegendComponent, TooltipComponent, DatasetComponent, CanvasRenderer]);

const props = withDefaults(
  defineProps<{
    option: EChartsOption;
    height?: number;
    /** 数据变了要不要重新 setOption（合并模式，避免整图重建） */
    notMerge?: boolean;
  }>(),
  { height: 220, notMerge: false }
);

const el = ref<HTMLDivElement | null>(null);
const chart = shallowRef<echarts.ECharts | null>(null);
let ro: ResizeObserver | null = null;

onMounted(() => {
  if (!el.value) return;
  chart.value = echarts.init(el.value, undefined, { renderer: "canvas" });
  chart.value.setOption(props.option);
  ro = new ResizeObserver(() => chart.value?.resize());
  ro.observe(el.value);
});

watch(
  () => props.option,
  (opt) => chart.value?.setOption(opt, props.notMerge),
  { deep: true }
);

onBeforeUnmount(() => {
  ro?.disconnect();
  chart.value?.dispose();
  chart.value = null;
});

defineExpose({ chart });
</script>

<template>
  <div ref="el" class="echart" :style="{ height: height + 'px' }" />
</template>
