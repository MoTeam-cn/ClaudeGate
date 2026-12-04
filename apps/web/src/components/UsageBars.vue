<script setup lang="ts">
import { computed } from "vue";
import { NProgress, NText } from "naive-ui";

import { usageLabel, usagePct } from "../utils/usage";

/**
 * 额度窗口进度条。
 * 窗口 key 是上游给的（five_hour / seven_day / seven_day_opus…），这里翻成短标签并按占用率上色。
 */
export interface UsageWindow {
  utilization: number | null;
  resetsAt: number | null;
  scopeLabel?: string;
}

const props = defineProps<{ windows: Record<string, UsageWindow>; max?: number }>();

const list = computed(() =>
  Object.entries(props.windows ?? {})
    .filter(([, w]) => w && w.utilization !== null && w.utilization !== undefined)
    .slice(0, props.max ?? 2)
    .map(([k, w]) => ({
      key: k,
      label: usageLabel(k, w),
      pct: usagePct(w)
    }))
);

function st(pct: number): "success" | "warning" | "error" {
  if (pct >= 95) return "error";
  if (pct >= 80) return "warning";
  return "success";
}
</script>

<template>
  <div v-if="list.length" style="display: flex; flex-direction: column; gap: 3px;">
    <div v-for="x in list" :key="x.key" style="display: flex; align-items: center; gap: 6px;">
      <n-text
        depth="3"
        style="font-size: 11px; width: 60px; flex: 0 0 60px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;"
        :title="x.label"
      >{{ x.label }}</n-text>
      <n-progress type="line" :percentage="x.pct" :height="6" :show-indicator="false" :status="st(x.pct)" style="flex: 1;" />
      <n-text depth="3" style="font-size: 11px; width: 34px; flex: 0 0 34px; text-align: right;">{{ x.pct }}%</n-text>
    </div>
  </div>
  <n-text v-else depth="3" style="font-size: 11px;">
    <slot name="empty" />
  </n-text>
</template>
