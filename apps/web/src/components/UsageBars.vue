<script setup lang="ts">
import { computed } from "vue";
import { NProgress, NText } from "naive-ui";
import { usageLabel, usagePct } from "../utils/usage";

/**
 * 额度窗口进度条。
 *
 * 窗口 key 由上游给（session / weekly_all / five_hour / seven_day / weekly_opus…），
 * 这里一律**全部显示**，不再截到前两个 —— 隐藏掉的窗口恰恰是最需要看的。
 *
 * 不在每行上再挂 tooltip：单元格已经有一份「全部窗口 + 完整重置时刻 + 还剩多久」的汇总，
 * 单行再弹一个只会互相打架（而且那层显示的是原始窗口名，跟左边的短标签对不上）。
 */
export interface UsageWindow {
  utilization: number | null;
  resetsAt: number | null;
  scopeLabel?: string;
}

const props = defineProps<{ windows: Record<string, UsageWindow> }>();

const list = computed(() =>
  Object.entries(props.windows ?? {})
    .filter(([, w]) => w && w.utilization !== null && w.utilization !== undefined)
    .map(([k, w]) => ({
      key: k,
      label: usageLabel(k, w),
      full: w.scopeLabel ? k + "（" + w.scopeLabel + "）" : k,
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
