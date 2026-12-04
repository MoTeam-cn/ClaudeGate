<script setup lang="ts">
import { computed, h, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import {
  NButton, NCard, NDataTable, NEmpty, NGi, NGrid, NInput, NSelect, NSpace, NSpin, NTag
} from "naive-ui";
import type { DataTableColumns } from "naive-ui";

import { useAsync } from "../composables/useAsync";
import { useIsMobile } from "../composables/useMedia";
import { tableScrollX } from "../utils/table";
import { oneLine, tip, tipPanel } from "../utils/tooltip";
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
 * 布局照 codex-gateway 的 Logs.vue：
 * 一张筛选卡（下拉 + 搜索 + 条数 + 刷新平铺一行），一张表格卡（上限高度 600 内部滚动）。
 * 不分页 —— 用「条数」下拉控制范围，避免表格底下再挂一排页码。
 *
 * 详情不占列：一行扫得完的列留在表里，长内容进 tooltip（tipPanel 会做颜色分层）。
 */
const { t } = useI18n();
const isMobile = useIsMobile();

const outcome = ref<string | null>(null);
const search = ref("");
const limit = ref("100");

const { data, loading, error, run } = useAsync(() => {
  const q: Record<string, unknown> = { limit: Number(limit.value), offset: 0 };
  if (outcome.value) q.outcome = outcome.value;
  if (search.value.trim()) q.search = search.value.trim();
  return get<Paged>("/logs/requests", q);
});
const load = (): Promise<unknown> => run();

const rows = computed(() => data.value?.rows ?? []);
const total = computed(() => data.value?.total ?? 0);

const outcomeOptions = computed(() => [
  { label: t("requestLogs.allOutcomes"), value: "" },
  { label: "ok", value: "ok" },
  { label: "blocked", value: "blocked" },
  { label: "error", value: "error" }
]);
const limitOptions = computed(() =>
  ["50", "100", "200", "500"].map((v) => ({ label: v + t("requestLogs.unit"), value: v })));

/** 枚举值上屏前先本地化：表格里直接露 ok / blocked / error 太生硬 */
function outcomeText(o: string): string {
  if (o === "ok") return t("requestLogs.outcomeOk");
  if (o === "blocked") return t("requestLogs.outcomeBlocked");
  if (o === "error") return t("requestLogs.outcomeError");
  return o || "—";
}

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

const columns = computed<DataTableColumns<Row>>(() => [
  {
    title: t("requestLogs.colTime"),
    key: "ts",
    width: 150,
    fixed: "left",
    render: (r) => h("span", { class: "mono" }, fmtTime(r.ts, true))
  },
  {
    title: t("requestLogs.colOutcome"),
    key: "outcome",
    width: 150,
    render: (r) =>
      h(NSpace, { size: 4, wrap: false }, {
        default: () => [
          h(NTag, { size: "tiny", bordered: false, type: outcomeType(r.outcome) }, { default: () => outcomeText(r.outcome) }),
          h(NTag, { size: "tiny", bordered: false, type: statusType(r.status) }, { default: () => String(r.status ?? "—") })
        ]
      })
  },
  {
    title: t("requestLogs.colModel"),
    key: "model",
    minWidth: 200,
    render: (r) => {
      const line = oneLine(
        h("span", { class: "mono" }, r.model ?? "—"),
        r.upstreamModel && r.upstreamModel !== r.model
          ? h(NTag, { size: "tiny", bordered: false, style: "opacity:.85" }, { default: () => t("requestLogs.tipSent") + " " + r.upstreamModel })
          : null
      );
      return tip(() => line, () =>
        tipPanel({
          title: t("requestLogs.tipModel"),
          rows: [
            { label: t("requestLogs.tipReq"), value: r.model ?? "—", strong: true },
            { label: t("requestLogs.tipSent"), value: r.upstreamModel || "—", dim: true }
          ]
        }));
    }
  },
  {
    title: t("requestLogs.colAccount"),
    key: "accountLabel",
    width: 150,
    render: (r) => h("span", { class: "cell-line" }, r.accountLabel ?? "—")
  },
  {
    title: t("requestLogs.colKey"),
    key: "apiKeyName",
    width: 130,
    render: (r) => h("span", { class: "cell-line dim" }, r.apiKeyName ?? "—")
  },
  {
    title: t("requestLogs.colTokens"),
    key: "promptTokens",
    width: 138,
    render: (r) => {
      const total = r.promptTokens + r.completionTokens;
      return tip(
        () => h("span", { class: "mono", style: "white-space:nowrap" },
          r.promptTokens + " / " + (r.cacheReadTokens ?? 0) + " / " + r.completionTokens),
        () =>
          tipPanel({
            title: t("requestLogs.tipTokens"),
            rows: [
              { label: t("requestLogs.tipIn"), value: String(r.promptTokens), strong: true },
              { label: t("requestLogs.tipCache"), value: String(r.cacheReadTokens ?? 0), dim: true },
              { label: t("requestLogs.tipCacheWrite"), value: String(r.cacheCreationTokens ?? 0), dim: true },
              { label: t("requestLogs.tipOut"), value: String(r.completionTokens), strong: true },
              { label: t("requestLogs.tipTotal"), value: String(total), strong: true }
            ]
          }));
    }
  },
  {
    title: t("requestLogs.colDuration"),
    key: "durationMs",
    width: 96,
    render: (r) =>
      tip(
        () => h("span", { class: "mono", style: "white-space:nowrap" },
          r.durationMs === null ? "—" : t("requestLogs.ms", { n: r.durationMs })),
        () =>
          tipPanel({
            title: t("requestLogs.tipDuration"),
            rows: [
              { label: t("requestLogs.tipTotalMs"), value: r.durationMs === null ? "—" : t("requestLogs.ms", { n: r.durationMs }), strong: true },
              { label: t("requestLogs.tipStream"), value: r.stream ? t("common.enabled") : t("common.disabled"), dim: true }
            ]
          }))
  },
  {
    title: t("requestLogs.colDetail"),
    key: "detail",
    minWidth: 180,
    render: (r) => {
      const text = r.blockReason || r.errorMessage || r.blockDetail || "—";
      return tip(() => h("span", { class: "dim mono" }, text.slice(0, 60)), () =>
        tipPanel({
          title: t("requestLogs.colDetail"),
          tags: [{ text: outcomeText(r.outcome), type: outcomeType(r.outcome) }],
          rows: [
            { label: t("requestLogs.tipBlock"), value: r.blockReason || "—", strong: !!r.blockReason },
            { label: t("requestLogs.tipError"), value: r.errorMessage || "—", dim: !r.errorMessage },
            { label: "ip", value: r.clientIp || "—", dim: true },
            { label: "route", value: (r.method ?? "") + " " + (r.path ?? ""), dim: true }
          ]
        }), 420);
    }
  }
]);

const scrollX = computed(() => tableScrollX(columns.value as any));

onMounted(() => void load());
</script>

<template>
  <div class="page">
    <!-- 筛选 -->
    <n-card size="small">
      <n-grid :cols="1" :x-gap="8" :y-gap="8" responsive="screen" item-responsive>
        <n-gi span="1 s:1 m:3">
          <n-select v-model:value="outcome" :options="outcomeOptions" clearable :placeholder="t('requestLogs.allOutcomes')" @update:value="load" />
        </n-gi>
        <n-gi span="1 s:1 m:5">
          <n-input v-model:value="search" :placeholder="t('requestLogs.searchPlaceholder')" clearable @keyup.enter="load" @clear="load" />
        </n-gi>
        <n-gi span="1 s:1 m:2">
          <n-select v-model:value="limit" :options="limitOptions" @update:value="load" />
        </n-gi>
        <n-gi span="1 s:1 m:2">
          <n-button type="primary" block :loading="loading" @click="load">{{ t("common.refresh") }}</n-button>
        </n-gi>
      </n-grid>
    </n-card>

    <!-- 列表 -->
    <n-card size="small" :title="t('requestLogs.title')">
      <template #header-extra>
        <span class="dim" style="font-size: 12px">{{ total }}{{ t("requestLogs.unit") }}</span>
      </template>

      <n-alert v-if="error" type="error" :bordered="false" style="margin-bottom: 10px;">{{ error }}</n-alert>

      <n-spin v-if="loading && !rows.length" style="display: block; margin: 30px auto" />
      <n-empty v-else-if="!rows.length" :description="t('requestLogs.empty')" style="padding: 30px 0" />

      <n-data-table
        v-else-if="!isMobile"
        :columns="columns"
        :data="rows"
        :bordered="false"
        size="small"
        :row-key="(r: Row) => r.id"
        :max-height="600"
        :scroll-x="scrollX"
      />

      <!-- 窄屏：一行一张卡，别指望横着滑 -->
      <n-space v-else vertical :size="8">
        <n-card v-for="r in rows" :key="r.id" size="small" embedded>
          <div class="row" style="justify-content: space-between">
            <span class="mono dim" style="font-size: 11px">{{ fmtTime(r.ts, true) }}</span>
            <span class="row" style="gap: 6px">
              <n-tag size="tiny" :bordered="false" :type="outcomeType(r.outcome)">{{ outcomeText(r.outcome) }}</n-tag>
              <n-tag size="tiny" :bordered="false" :type="statusType(r.status)">{{ r.status ?? "—" }}</n-tag>
            </span>
          </div>
          <div style="margin-top: 4px">{{ r.model ?? "—" }}</div>
          <div class="dim mono" style="font-size: 11px; margin-top: 4px">
            {{ r.accountLabel ?? "—" }} · {{ t("requestLogs.tipIn") }}{{ r.promptTokens }}/{{ t("requestLogs.tipOut") }}{{ r.completionTokens }}
            · {{ r.durationMs === null ? "—" : t("requestLogs.ms", { n: r.durationMs }) }}
          </div>
          <div v-if="r.blockReason || r.errorMessage" class="dim mono" style="font-size: 11px; margin-top: 2px">
            {{ (r.blockReason || r.errorMessage || "").slice(0, 90) }}
          </div>
        </n-card>
      </n-space>
    </n-card>
  </div>
</template>
