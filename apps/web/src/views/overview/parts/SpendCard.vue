<script setup lang="ts">
import { computed, onMounted } from "vue";
import { useI18n } from "vue-i18n";
import { NCard, NStatistic, NTag } from "naive-ui";

import { get } from "@/api/client";
import { useAsync } from "@/composables/useAsync";
import { fmtUsd } from "@/utils/money";

/**
 * 概览上的「今日花费」。
 *
 * 金额来自后端（微美元整数），这里只格式化；附一行「未定价 N 次」，
 * 因为查不到价的请求金额按 0 记，不说明会让人以为真的很便宜。
 */
interface Bucket {
  requests: number;
  microUsd: number;
  unpriced: number;
}

const { t } = useI18n();
const { data, run } = useAsync(() =>
  get<{ total: Bucket; buckets: Array<{ label: string; microUsd: number }> }>("/usage/money?range=day&groupBy=model")
);

const total = computed(() => data.value?.total ?? null);
const top = computed(() => (data.value?.buckets ?? []).slice(0, 3));

onMounted(() => void run({ silent: true }));
</script>

<template>
  <n-card size="small" :title="t('overview.spendToday')">
    <template v-if="total">
      <n-statistic :value="fmtUsd(total.microUsd)">
        <template #suffix>
          <span class="dim" style="font-size: 12px">{{ total.requests }} {{ t("overview.spendReqs") }}</span>
        </template>
      </n-statistic>
      <div class="spend-top">
        <div v-for="b in top" :key="b.label" class="spend-row">
          <span class="spend-name">{{ b.label }}</span>
          <span class="num dim">{{ fmtUsd(b.microUsd) }}</span>
        </div>
      </div>
      <n-tag v-if="total.unpriced > 0" size="tiny" :bordered="false" type="warning" style="margin-top: 8px">
        {{ t("overview.spendUnpriced", { n: total.unpriced }) }}
      </n-tag>
    </template>
    <div v-else class="dim" style="font-size: 12.5px">{{ t("overview.spendNone") }}</div>
  </n-card>
</template>
