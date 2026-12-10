<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { NCard, NTag, NTooltip } from "naive-ui";

import { useNow } from "@/composables/useNow";
import type { PoolStat } from "@/composables/useOverview";
import { countdown, fmtTime } from "@/utils/format";

/**
 * 封禁原因：优先用后端给的结构化 code 翻译，翻不到才回退 reason 原文。
 * 服务端没有语言上下文，reason 永远是中文 —— 直接显示就等于锁死中文。
 */
function reasonText(a: { reason?: string | null; code?: string | null; params?: Record<string, string | number> | null }): string {
  if (a.code) {
    const key = "exhausted." + a.code;
    const out = t(key, a.params ?? {});
    if (out !== key) return out;
  }
  return a.reason || t("accounts.statusExhausted");
}

/**
 * 卡住的号：冷却中 + 额度用尽，带倒计时。
 * 概览里最容易被忽略的一栏 —— 只剩数字的话用户还得自己去号池页翻。
 */
const props = defineProps<{ pool: PoolStat | null }>();
const { t } = useI18n();
const now = useNow();

const stuck = computed(() => {
  const p = props.pool;
  if (!p) return [];
  const out: Array<{ key: string; label: string; until: number; why: string; type: "warning" | "error" }> = [];
  for (const a of p.coolingList ?? []) {
    out.push({ key: "c" + a.id, label: a.label, until: a.until, why: t("accounts.statusCooling"), type: "warning" });
  }
  for (const a of p.exhaustedList ?? []) {
    out.push({
      key: "e" + a.id,
      label: a.label,
      until: a.until,
      why: reasonText(a),
      type: "error"
    });
  }
  return out.sort((x, y) => x.until - y.until);
});
</script>

<template>
  <n-card size="small" :title="t('overview.stuckTitle')">
    <div v-if="stuck.length" class="stack" style="gap: 8px;">
      <div v-for="s in stuck" :key="s.key" class="row" style="justify-content: space-between; gap: 8px;">
        <div class="cell-line" style="min-width: 0;">
          <n-tag size="tiny" :bordered="false" :type="s.type">{{ s.why }}</n-tag>
          <span style="font-size: 12.5px;">{{ s.label }}</span>
        </div>
        <n-tooltip>
          <template #trigger>
            <span class="num dim">{{ countdown(s.until * 1000, now) }}</span>
          </template>
          {{ fmtTime(s.until * 1000, true) }}
        </n-tooltip>
      </div>
    </div>
    <div v-else class="dim" style="font-size: 12.5px;">{{ t("overview.stuckNone") }}</div>
  </n-card>
</template>
