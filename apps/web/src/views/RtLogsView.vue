<script setup lang="ts">
import { computed, h, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { NButton, NCard, NDataTable, NInput, NPagination, NSelect, NSpace, NTag } from "naive-ui";
import type { DataTableColumns } from "naive-ui";

import PageHeader from "../components/PageHeader.vue";
import { useAsync } from "../composables/useAsync";
import { fmtTime } from "../utils/format";
import { getRaw } from "../api/client";

interface Row { id: number; ts: number; level: string; scope: string | null; message: string }

const { t } = useI18n();
const page = ref(1);
const pageSize = 100;
const level = ref<string | null>(null);
const search = ref("");

const { data, loading, error, run } = useAsync(() => {
  const q: Record<string, unknown> = { limit: pageSize, offset: (page.value - 1) * pageSize };
  if (level.value) q.level = level.value;
  if (search.value.trim()) q.search = search.value.trim();
  return getRaw<{ rows: Row[]; total: number }>("/logs/runtime", q);
});
const load = (): Promise<unknown> => run();

const rows = computed(() => data.value?.rows ?? []);
const total = computed(() => data.value?.total ?? 0);

function requery(): void {
  page.value = 1;
  void load();
}

function levelType(l: string): "default" | "info" | "warning" | "error" {
  if (l === "error") return "error";
  if (l === "warn") return "warning";
  if (l === "debug") return "default";
  return "info";
}

const levelOptions = ["debug", "info", "warn", "error"].map((v) => ({ label: v, value: v }));

const columns = computed<DataTableColumns<Row>>(() => [
  { title: t("runtimeLogs.colTime"), key: "ts", width: 120, render: (r) => fmtTime(r.ts) },
  {
    title: t("runtimeLogs.colLevel"), key: "level", width: 84,
    render: (r) => h(NTag, { size: "small", type: levelType(r.level) }, { default: () => r.level })
  },
  { title: t("runtimeLogs.colScope"), key: "scope", width: 110 },
  { title: t("runtimeLogs.colMessage"), key: "message", minWidth: 420, ellipsis: { tooltip: true } }
]);

onMounted(() => void load());
</script>

<template>
  <page-header :title="t('runtimeLogs.title')" :subtitle="t('runtimeLogs.subtitle', { n: total })" :loading="loading" :error="!!error" />

  <n-card size="small">
    <template #header>
      <n-space align="center">
        <n-select
          v-model:value="level" style="width: 140px;" clearable
          :placeholder="t('runtimeLogs.allLevels')" :options="levelOptions" @update:value="requery"
        />
        <n-input
          v-model:value="search" style="width: 220px;"
          :placeholder="t('runtimeLogs.searchPlaceholder')" @keyup.enter="requery"
        />
        <n-button size="small" :loading="loading" @click="requery">{{ t('common.query') }}</n-button>
        <n-button size="small" quaternary @click="load">{{ t('common.refresh') }}</n-button>
      </n-space>
    </template>

    <n-data-table :columns="columns" :data="rows" :loading="loading" :bordered="false" size="small"
      :row-key="(r: Row) => r.id" />

    <div style="margin-top: 12px; display: flex; justify-content: flex-end;">
      <n-pagination v-model:page="page" :page-size="pageSize" :item-count="total" @update:page="load" />
    </div>
  </n-card>
</template>
