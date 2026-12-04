<script setup lang="ts">
import { computed, h, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import {
  NButton, NCard, NDataTable, NDescriptions, NDescriptionsItem, NInput, NSelect, NTag
} from "naive-ui";
import type { DataTableColumns } from "naive-ui";

import { useAsync } from "../composables/useAsync";
import { fmtTime } from "../utils/format";
import { get } from "../api/client";

interface Row {
  id: string;
  ts: number;
  clientIp?: string;
  protocol?: string;
  method?: string;
  path?: string;
  apiKeyName: string | null;
  model: string | null;
  upstreamModel?: string | null;
  accountLabel: string | null;
  status: number | null;
  outcome: string;
  blockReason: string | null;
  blockDetail?: string | null;
  durationMs: number | null;
  stream?: boolean;
  promptTokens: number;
  completionTokens: number;
  cacheReadTokens?: number;
  cacheCreationTokens?: number;
  errorMessage: string | null;
  userAgent?: string | null;
}

interface Paged { rows: Row[]; total: number }

/**
 * 请求日志。
 *
 * 分页交给 n-data-table 自己管（remote 模式），不再手写一排按钮 ——
 * 它还顺带给了页码跳转和每页条数。行可展开：明细放在展开区里，
 * 列表本身只留「一眼扫」的列，不会因为多了十几个字段就横向滚成一条缝。
 */
const { t } = useI18n();

const page = ref(1);
const pageSize = ref(30);
const outcome = ref<string | null>(null);
const search = ref("");

const { data, loading, error, run } = useAsync(() => {
  const q: Record<string, unknown> = { limit: pageSize.value, offset: (page.value - 1) * pageSize.value };
  if (outcome.value) q.outcome = outcome.value;
  if (search.value.trim()) q.search = search.value.trim();
  return get<Paged>("/logs/requests", q);
});
const load = (): Promise<unknown> => run();

const rows = computed(() => data.value?.rows ?? []);
const total = computed(() => data.value?.total ?? 0);

function requery(): void {
  page.value = 1;
  void load();
}

function onPage(p: number): void {
  page.value = p;
  void load();
}

function onPageSize(n: number): void {
  pageSize.value = n;
  page.value = 1;
  void load();
}

const outcomeOptions = computed(() => [
  { label: "ok", value: "ok" },
  { label: "blocked", value: "blocked" },
  { label: "error", value: "error" }
]);

function outcomeType(o: string): "success" | "warning" | "error" | "default" {
  if (o === "ok") return "success";
  if (o === "blocked") return "warning";
  if (o === "error") return "error";
  return "default";
}

function statusType(s: number | null): "success" | "warning" | "error" | "default" {
  if (!s) return "default";
  if (s < 300) return "success";
  if (s < 500) return "warning";
  return "error";
}

/** 一个模型名 + 上游模型不同时，用小字标出差异（改写过才会不同） */
function modelCell(r: Row) {
  return h("div", { style: "min-width:0" }, [
    h("div", { class: "cell mono" }, r.model ?? "—"),
    r.upstreamModel && r.upstreamModel !== r.model
      ? h("div", { class: "cell-sub mono" }, "→ " + r.upstreamModel)
      : null
  ]);
}

const columns = computed<DataTableColumns<Row>>(() => [
  { type: "expand", width: 28, renderExpand: (r: Row) => renderDetail(r) },
  {
    title: t("requestLogs.colTime"),
    key: "ts",
    width: 150,
    sorter: (a, b) => a.ts - b.ts,
    render: (r) => h("span", { class: "mono dim" }, fmtTime(r.ts, true))
  },
  {
    title: t("requestLogs.colOutcome"),
    key: "outcome",
    width: 150,
    render: (r) => h("div", { class: "cell" }, [
      h(NTag, { size: "tiny", bordered: false, type: outcomeType(r.outcome) }, { default: () => r.outcome }),
      h(NTag, { size: "tiny", bordered: false, type: statusType(r.status) }, { default: () => String(r.status ?? "—") })
    ])
  },
  { title: t("requestLogs.colModel"), key: "model", minWidth: 190, render: modelCell },
  {
    title: t("requestLogs.colAccount"),
    key: "accountLabel",
    width: 150,
    render: (r) => h("span", { class: "cell" }, r.accountLabel ?? "—")
  },
  {
    title: t("requestLogs.colKey"),
    key: "apiKeyName",
    width: 130,
    render: (r) => h("span", { class: "cell dim" }, r.apiKeyName ?? "—")
  },
  {
    title: t("requestLogs.colTokens"),
    key: "promptTokens",
    width: 120,
    align: "right",
    render: (r) => h("div", { style: "text-align:right" }, [
      h("div", { class: "num" }, (r.promptTokens + r.completionTokens).toLocaleString()),
      h("div", { class: "cell-sub num" }, "in " + r.promptTokens + " / out " + r.completionTokens)
    ])
  },
  {
    title: t("requestLogs.colDuration"),
    key: "durationMs",
    width: 92,
    align: "right",
    sorter: (a, b) => (a.durationMs ?? 0) - (b.durationMs ?? 0),
    render: (r) => h("span", { class: "num dim" }, r.durationMs === null ? "—" : r.durationMs + " " + t("requestLogs.ms"))
  }
]);

function renderDetail(r: Row) {
  return h(NDescriptions, { column: 2, size: "small", bordered: true, labelPlacement: "left" }, {
    default: () => [
      h(NDescriptionsItem, { label: "id" }, { default: () => h("span", { class: "mono" }, r.id) }),
      h(NDescriptionsItem, { label: "ip" }, { default: () => h("span", { class: "mono" }, r.clientIp ?? "—") }),
      h(NDescriptionsItem, { label: "route" }, {
        default: () => h("span", { class: "mono" }, (r.method ?? "") + " " + (r.path ?? "") + (r.stream ? " (stream)" : ""))
      }),
      h(NDescriptionsItem, { label: "cache" }, {
        default: () => h("span", { class: "num" }, "read " + (r.cacheReadTokens ?? 0) + " / write " + (r.cacheCreationTokens ?? 0))
      }),
      h(NDescriptionsItem, { label: t("requestLogs.colError"), span: 2 }, {
        default: () =>
          r.errorMessage || r.blockReason
            ? h("span", { style: "color: var(--cg-danger)" }, [r.errorMessage, r.blockReason, r.blockDetail].filter(Boolean).join(" · "))
            : h("span", { class: "dim" }, "—")
      }),
      h(NDescriptionsItem, { label: "ua", span: 2 }, {
        default: () => h("span", { class: "mono dim" }, r.userAgent ?? "—")
      })
    ]
  });
}

const pagination = computed(() => ({
  page: page.value,
  pageSize: pageSize.value,
  itemCount: total.value,
  showSizePicker: true,
  pageSizes: [20, 50, 100],
  prefix: () => t("common.total", { n: total.value })
}));

onMounted(() => void load());
</script>

<template>
  <div class="page">
    <n-card size="small">
      <template #header>
        <div class="row" style="gap:8px">
          <n-select
            v-model:value="outcome"
            style="width: 140px"
            clearable
            size="small"
            :placeholder="t('requestLogs.allOutcomes')"
            :options="outcomeOptions"
            @update:value="requery"
          />
          <n-input
            v-model:value="search"
            style="width: 240px"
            size="small"
            clearable
            :placeholder="t('requestLogs.searchPlaceholder')"
            @keyup.enter="requery"
            @clear="requery"
          />
          <n-button size="small" :loading="loading" @click="requery">{{ t("common.query") }}</n-button>
        </div>
      </template>

      <n-alert v-if="error" type="error" :bordered="false" style="margin-bottom: 10px;">{{ error }}</n-alert>

      <n-data-table
        remote
        :columns="columns"
        :data="rows"
        :loading="loading"
        :bordered="false"
        size="small"
        :row-key="(r: Row) => r.id"
        :pagination="pagination"
        :scroll-x="1080"
        @update:page="onPage"
        @update:page-size="onPageSize"
      />
    </n-card>
  </div>
</template>
