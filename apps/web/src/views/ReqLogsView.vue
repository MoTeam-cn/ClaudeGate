<script setup lang="ts">
import { computed, h, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { NButton, NCard, NDataTable, NInput, NPagination, NSelect, NSpace, NTag, NText } from "naive-ui";
import type { DataTableColumns } from "naive-ui";

import PageHeader from "../components/PageHeader.vue";
import { useAsync } from "../composables/useAsync";
import { fmtTime } from "../utils/format";
import { getRaw } from "../api/client";

interface Row {
  id: string; ts: number; apiKeyName: string | null; model: string | null;
  accountLabel: string | null; status: number | null; outcome: string;
  blockReason: string | null; durationMs: number | null;
  promptTokens: number; completionTokens: number; errorMessage: string | null;
}

interface Paged { rows: Row[]; total: number }

const { t } = useI18n();
const page = ref(1);
const pageSize = 30;
const outcome = ref<string | null>(null);
const search = ref("");

const { data, loading, error, run } = useAsync(() => {
  const q: Record<string, unknown> = { limit: pageSize, offset: (page.value - 1) * pageSize };
  if (outcome.value) q.outcome = outcome.value;
  if (search.value.trim()) q.search = search.value.trim();
  return getRaw<Paged>("/logs/requests", q);
});
const load = (): Promise<unknown> => run();

const rows = computed(() => data.value?.rows ?? []);
const total = computed(() => data.value?.total ?? 0);

function requery(): void {
  page.value = 1;
  void load();
}

function outcomeType(o: string): "success" | "warning" | "error" | "default" {
  if (o === "ok") return "success";
  if (o === "blocked") return "warning";
  if (o === "error") return "error";
  return "default";
}

const outcomeOptions = [
  { label: "ok", value: "ok" },
  { label: "blocked", value: "blocked" },
  { label: "error", value: "error" }
];

const columns = computed<DataTableColumns<Row>>(() => [
  {
    title: t("requestLogs.colTime"), key: "ts", width: 160,
    render: (r) => h(NText, { depth: 3, style: "font-size:12px" }, { default: () => fmtTime(r.ts, true) })
  },
  {
    title: t("requestLogs.colOutcome"), key: "outcome", width: 96,
    render: (r) => h(NTag, { size: "small", type: outcomeType(r.outcome) }, { default: () => r.outcome })
  },
  { title: t("requestLogs.colStatus"), key: "status", width: 84 },
  { title: t("requestLogs.colModel"), key: "model", minWidth: 170, ellipsis: { tooltip: true } },
  {
    title: t("requestLogs.colAccount"), key: "accountLabel", width: 130,
    render: (r) => h(NText, { depth: 2 }, { default: () => r.accountLabel || "—" })
  },
  {
    title: t("requestLogs.colKey"), key: "apiKeyName", width: 120,
    render: (r) => h(NText, { depth: 2 }, { default: () => r.apiKeyName || "—" })
  },
  {
    title: t("requestLogs.colTokens"), key: "tokens", width: 140,
    render: (r) => h(NText, { depth: 3, style: "font-size:12px" }, {
      default: () => t("requestLogs.tokens", { i: r.promptTokens, o: r.completionTokens })
    })
  },
  {
    title: t("requestLogs.colDuration"), key: "durationMs", width: 92,
    render: (r) => h(NText, { depth: 3, style: "font-size:12px" },
      { default: () => (r.durationMs === null ? "—" : t("requestLogs.ms", { n: r.durationMs })) })
  },
  {
    title: t("requestLogs.colError"), key: "errorMessage", minWidth: 180, ellipsis: { tooltip: true },
    render: (r) => h(NText, { type: "error", style: "font-size:12px" },
      { default: () => r.errorMessage || r.blockReason || "" })
  }
]);

onMounted(() => void load());
</script>

<template>
  <page-header :title="t('requestLogs.title')" :subtitle="t('requestLogs.subtitle', { n: total })" :loading="loading" :error="!!error" />

  <n-card size="small">
    <template #header>
      <n-space align="center">
        <n-select
          v-model:value="outcome" style="width: 150px;" clearable
          :placeholder="t('requestLogs.allOutcomes')" :options="outcomeOptions"
          @update:value="requery"
        />
        <n-input
          v-model:value="search" style="width: 220px;"
          :placeholder="t('requestLogs.searchPlaceholder')" @keyup.enter="requery"
        />
        <n-button size="small" :loading="loading" @click="requery">{{ t('common.query') }}</n-button>
      </n-space>
    </template>

    <n-data-table :columns="columns" :data="rows" :loading="loading" :bordered="false" size="small"
      :row-key="(r: Row) => r.id" />

    <div style="margin-top: 12px; display: flex; justify-content: flex-end;">
      <n-pagination v-model:page="page" :page-size="pageSize" :item-count="total" @update:page="load" />
    </div>
  </n-card>
</template>
