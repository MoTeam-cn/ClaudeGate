<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { NCard, NGi, NGrid } from "naive-ui";

import PieChart, { type Slice } from "./PieChart.vue";
import type { PoolStat } from "@/composables/useOverview";
import type { Trace } from "./trace-model";

/**
 * 概览上的三张占比图：号池状态、请求结果、模型分布。
 *
 * 单独拆出来是因为概览页本身已经够长 —— 数据聚合和渲染都搬到这里，
 * 页面只负责摆位置。
 */
const props = defineProps<{
  pool: PoolStat | null;
  stats: { totalRequests: number; blocked: number; errors: number } | null;
  traces: Trace[];
}>();

const { t } = useI18n();

const palette = ["#4c8dff", "#22a06b", "#d99a1b", "#a06bd9", "#e88080", "#6ad0ff"];

const poolSlices = computed<Slice[]>(() => {
  const p = props.pool;
  if (!p) return [];
  return [
    { label: t("overview.statActive"), value: p.active, color: "#22a06b" },
    { label: t("overview.statCooling"), value: p.cooling, color: "#d99a1b" },
    { label: t("overview.statExhausted"), value: p.exhausted, color: "#e88080" },
    { label: t("overview.statDisabled"), value: p.disabled, color: "#6b7280" }
  ].filter((x) => x.value > 0);
});

const resultSlices = computed<Slice[]>(() => {
  const s = props.stats;
  if (!s) return [];
  const ok = Math.max(0, s.totalRequests - s.blocked - s.errors);
  return [
    { label: t("overview.statOk"), value: ok, color: "#22a06b" },
    { label: t("overview.statBlocked"), value: s.blocked, color: "#d99a1b" },
    { label: t("overview.statErrors"), value: s.errors, color: "#e88080" }
  ].filter((x) => x.value > 0);
});

const modelSlices = computed<Slice[]>(() => {
  const acc = new Map<string, number>();
  /*
   * 没有模型名的请求不进这张图。
   *
   * 以前是 `tr.model || "—"` —— 一条杂项就把所有空模型聚成一个「—」扇区，
   * 看起来像「未知模型」占了一大块，其实只是被拒的请求（连 body 都没解析）。
   */
  for (const tr of props.traces) {
    if (!tr.model) continue;
    acc.set(tr.model, (acc.get(tr.model) ?? 0) + 1);
  }
  return [...acc.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([label, value], i) => ({ label, value, color: palette[i % palette.length]! }));
});
</script>

<template>
  <!-- 号池构成与顶部四个关键数重复，不再摆一张饼 -->
  <div class="ov-grid ov-grid-2">
    <n-card size="small" :title="t('overview.pieResults')">
      <pie-chart v-if="resultSlices.length" :items="resultSlices" :caption="t('overview.pieRequests')" />
      <div v-else class="dim" style="font-size: 12.5px;">{{ t("overview.pieEmpty") }}</div>
    </n-card>
    <n-card size="small" :title="t('overview.pieModels')">
      <pie-chart v-if="modelSlices.length" :items="modelSlices" :caption="t('overview.pieCalls')" />
      <div v-else class="dim" style="font-size: 12.5px;">{{ t("overview.pieEmpty") }}</div>
    </n-card>
  </div>
</template>
