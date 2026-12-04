<script setup lang="ts">
import { computed } from "vue";
import { NProgress, NText } from "naive-ui";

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

const LABELS: Record<string, string> = {
  five_hour: "5h",
  fiveHour: "5h",
  "5h": "5h",
  seven_day: "7d",
  sevenDay: "7d",
  "7d": "7d",
  seven_day_opus: "7d Opus",
  seven_day_sonnet: "7d Sonnet",
  seven_day_oauth_apps: "7d OAuth"
};

const list = computed(() =>
  Object.entries(props.windows ?? {})
    .filter(([, w]) => w && w.utilization !== null && w.utilization !== undefined)
    .slice(0, props.max ?? 2)
    .map(([k, w]) => ({
      key: k,
      label: w.scopeLabel || LABELS[k] || k,
      pct: Math.min(100, Math.round((w.utilization ?? 0) * 100))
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
      <n-text depth="3" style="font-size: 11px; width: 56px;">{{ x.label }}</n-text>
      <n-progress type="line" :percentage="x.pct" :height="6" :show-indicator="false" :status="st(x.pct)" style="flex: 1;" />
      <n-text depth="3" style="font-size: 11px; width: 34px; text-align: right;">{{ x.pct }}%</n-text>
    </div>
  </div>
  <n-text v-else depth="3" style="font-size: 11px;">
    <slot name="empty" />
  </n-text>
</template>
