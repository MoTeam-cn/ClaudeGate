<script setup lang="ts">
import { computed, h, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { NButton, NCard, NDataTable, NGi, NGrid, NRadioGroup, NRadioButton, NSkeleton, NStatistic, NTag } from "naive-ui";
import type { DataTableColumns } from "naive-ui";

import { get } from "@/api/client";
import { useAsync } from "@/composables/useAsync";
import { fmtUsd } from "@/utils/money";
import PricingNote from "./parts/PricingNote.vue";

/**
 * 用量与费用。
 *
 * 回答三个问题：今天花了多少、钱花在哪个模型/Key/账号上、这些价是从哪来的。
 * 金额全部由后端算好（微美元整数），前端只做格式化 —— 两边各算一遍迟早对不上。
 */
interface Bucket {
  key: string;
  label: string;
  requests: number;
  promptTokens: number;
  completionTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  microUsd: number;
  unpriced: number;
}

interface MoneyData {
  from: number;
  to: number;
  total: Bucket;
  buckets: Bucket[];
  series: Array<{ day: string; microUsd: number; requests: number }>;
}

const { t } = useI18n();

const range = ref<"day" | "week" | "month" | "all">("day");
const groupBy = ref<"model" | "key" | "account" | "day">("model");

const { data, loading, run } = useAsync(() =>
  get<MoneyData>("/usage/money?range=" + range.value + "&groupBy=" + groupBy.value)
);

const load = (): Promise<unknown> => run({ silent: true });

function switchRange(v: "day" | "week" | "month" | "all"): void {
  range.value = v;
  void load();
}
function switchGroup(v: "model" | "key" | "account" | "day"): void {
  groupBy.value = v;
  void load();
}

const columns = computed<DataTableColumns<Bucket>>(() => [
  {
    title: t("usage.colGroup"),
    key: "label",
    minWidth: 200,
    render: (b) => b.label
  },
  {
    title: t("usage.colRequests"),
    key: "requests",
    width: 110,
    align: "right" as const,
    render: (b) => b.requests.toLocaleString()
  },
  {
    title: t("usage.colTokens"),
    key: "tokens",
    width: 150,
    align: "right" as const,
    render: (b) =>
      (b.promptTokens + b.completionTokens + b.cacheReadTokens + b.cacheCreationTokens).toLocaleString()
  },
  {
    title: t("usage.colCost"),
    key: "microUsd",
    width: 130,
    align: "right" as const,
    render: (b) =>
      h("div", { style: "display:flex;flex-direction:column;align-items:flex-end" }, [
        h("span", { class: "num" }, fmtUsd(b.microUsd)),
        b.unpriced > 0
          ? h(NTag, { size: "tiny", bordered: false, type: "warning" }, { default: () => t("usage.unpriced", { n: b.unpriced }) })
          : null
      ])
  }
]);

onMounted(() => void run());
</script>

<template>
  <div class="page">
    <div class="row" style="justify-content: space-between; flex-wrap: wrap; gap: 10px">
      <n-radio-group :value="range" size="small" @update:value="switchRange">
        <n-radio-button value="day">{{ t("usage.rangeDay") }}</n-radio-button>
        <n-radio-button value="week">{{ t("usage.rangeWeek") }}</n-radio-button>
        <n-radio-button value="month">{{ t("usage.rangeMonth") }}</n-radio-button>
        <n-radio-button value="all">{{ t("usage.rangeAll") }}</n-radio-button>
      </n-radio-group>
      <n-radio-group :value="groupBy" size="small" @update:value="switchGroup">
        <n-radio-button value="model">{{ t("usage.groupModel") }}</n-radio-button>
        <n-radio-button value="key">{{ t("usage.groupKey") }}</n-radio-button>
        <n-radio-button value="account">{{ t("usage.groupAccount") }}</n-radio-button>
        <n-radio-button value="day">{{ t("usage.groupDay") }}</n-radio-button>
      </n-radio-group>
    </div>

    <n-grid v-if="data" :cols="3" :x-gap="12" responsive="screen" item-responsive>
      <n-gi span="3 s:1">
        <n-card size="small">
          <n-statistic :label="t('usage.totalCost')" :value="fmtUsd(data.total.microUsd)" />
        </n-card>
      </n-gi>
      <n-gi span="3 s:1">
        <n-card size="small">
          <n-statistic :label="t('usage.totalRequests')" :value="data.total.requests" />
        </n-card>
      </n-gi>
      <n-gi span="3 s:1">
        <n-card size="small">
          <n-statistic :label="t('usage.totalTokens')" :value="data.total.promptTokens + data.total.completionTokens + data.total.cacheReadTokens + data.total.cacheCreationTokens" />
        </n-card>
      </n-gi>
    </n-grid>

    <n-card size="small" :title="t('usage.detailTitle')">
      <n-data-table
        v-if="data"
        :columns="columns"
        :data="data.buckets"
        :row-key="(b) => b.key"
        :bordered="false"
        size="small"
        :scroll-x="560"
      />
      <n-skeleton v-else-if="loading" height="180px" />
    </n-card>

    <pricing-note />
  </div>
</template>
