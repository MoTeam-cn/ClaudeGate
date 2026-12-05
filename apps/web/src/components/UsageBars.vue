<script setup lang="ts">
import { computed } from "vue";
import { NProgress, NText, NTooltip } from "naive-ui";
import { useI18n } from "vue-i18n";

import { fmtTime, leftText } from "../utils/format";
import { usageLabel, usagePct } from "../utils/usage";

/**
 * 额度窗口进度条。
 *
 * 窗口 key 由上游给（session / weekly_all / five_hour / seven_day / weekly_opus…），
 * 这里一律**全部显示**，不再截到前两个 —— 隐藏掉的窗口恰恰是最需要看的。
 * 重置时刻带完整年月日，7 天窗口才看得出是哪天。
 */
export interface UsageWindow {
  utilization: number | null;
  resetsAt: number | null;
  scopeLabel?: string;
}

const props = defineProps<{ windows: Record<string, UsageWindow> }>();

const { t } = useI18n();

const list = computed(() =>
  Object.entries(props.windows ?? {})
    .filter(([, w]) => w && w.utilization !== null && w.utilization !== undefined)
    .map(([k, w]) => ({
      key: k,
      label: usageLabel(k, w),
      full: w.scopeLabel ? k + "（" + w.scopeLabel + "）" : k,
      pct: usagePct(w),
      reset: w.resetsAt ? fmtTime(w.resetsAt * 1000) : null,
      left: w.resetsAt ? leftText(t, w.resetsAt) : null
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
    <n-tooltip v-for="x in list" :key="x.key" placement="top" :delay="200">
      <template #trigger>
        <div style="display: flex; align-items: center; gap: 6px;">
          <n-text
            depth="3"
            style="font-size: 11px; width: 60px; flex: 0 0 60px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;"
          >{{ x.label }}</n-text>
          <n-progress type="line" :percentage="x.pct" :height="6" :show-indicator="false" :status="st(x.pct)" style="flex: 1;" />
          <n-text depth="3" style="font-size: 11px; width: 34px; flex: 0 0 34px; text-align: right;">{{ x.pct }}%</n-text>
        </div>
      </template>
      <div style="font-size: 12px; line-height: 1.6;">
        <div>{{ x.full }}</div>
        <div>{{ x.pct }}%</div>
        <template v-if="x.reset">
          <div>{{ t("accounts.resetsAt") }}：{{ x.reset }}</div>
          <div>{{ x.left }}</div>
        </template>
        <div v-else>{{ t("accounts.resetUnknown") }}</div>
      </div>
    </n-tooltip>
  </div>
  <n-text v-else depth="3" style="font-size: 11px;">
    <slot name="empty" />
  </n-text>
</template>
