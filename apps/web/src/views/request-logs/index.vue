<script setup lang="ts">
import { outcomeType, statusType } from "./logic";
import { computed, h, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { NSkeleton,
  NButton, NCard, NDataTable, NEmpty, NGi, NGrid, NInput, NSelect, NSpace, NSpin, NTag
} from "naive-ui";
import type { DataTableColumns } from "naive-ui";
import RequestDetail from "./parts/RequestDetail.vue";

import { useAsync } from "@/composables/useAsync";
import { useIsMobile } from "@/composables/useMedia";
import { useTableHeight } from "@/composables/useTableHeight";
import { tableScrollX } from "@/utils/table";
import { lines, oneLine, tip } from "@/utils/tooltip";
import { fmtTime } from "@/utils/format";
import { get } from "@/api/client";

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
 * 详情不占列：一行扫得完的列留在表里，长内容进 tooltip。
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
  { label: outcomeText("ok"), value: "ok" },
  { label: outcomeText("blocked"), value: "blocked" },
  { label: outcomeText("error"), value: "error" }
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

const columns = computed<DataTableColumns<Row>>(() => [
  {
    title: t("requestLogs.colTime"),
    key: "ts",
    /* 固定居左：横滑看后面的列时，时间轴不能跑掉 */
    width: 150,
    fixed: "left" as const,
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
        lines(
          t("requestLogs.tipReq") + "：" + (r.model ?? "—"),
          t("requestLogs.tipSent") + "：" + (r.upstreamModel || "—")
        ));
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
          lines(
            t("requestLogs.tipIn") + "：" + r.promptTokens,
            t("requestLogs.tipCache") + "：" + (r.cacheReadTokens ?? 0),
            t("requestLogs.tipCacheWrite") + "：" + (r.cacheCreationTokens ?? 0),
            t("requestLogs.tipOut") + "：" + r.completionTokens,
            t("requestLogs.tipTotal") + "：" + total
          ));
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
          lines(
            t("requestLogs.tipTotalMs") + "：" + (r.durationMs === null ? "—" : t("requestLogs.ms", { n: r.durationMs })),
            t("requestLogs.tipStream") + "：" + (r.stream ? t("common.enabled") : t("common.disabled"))
          ))
  },
  {
    title: t("requestLogs.colDetail"),
    key: "detail",
    minWidth: 180,
    render: (r) => {
      const text = r.blockReason || r.errorMessage || r.blockDetail || "—";
      return tip(() => h("span", { class: "dim mono", style: "white-space: nowrap; overflow: hidden; text-overflow: ellipsis; display: block;" }, text.slice(0, 60)), () =>
        lines(
          r.blockReason ? t("requestLogs.tipBlock") + "：" + r.blockReason : null,
          r.errorMessage ? t("requestLogs.tipError") + "：" + r.errorMessage : null,
          r.blockDetail && r.blockDetail !== r.blockReason ? r.blockDetail : null,
          "ip：" + (r.clientIp || "—"),
          "route：" + ((r.method ?? "") + " " + (r.path ?? ""))
        ), 460);
    }
  }
]);

/* 详情抽屉：日志是「一条接一条看」的，抽屉不遮挡列表 */
const detailId = ref<string | null>(null);
const detailShow = ref(false);
function openDetail(r: Row): void {
  detailId.value = r.id;
  detailShow.value = true;
}

/* 行尾的「详情」：点开右侧抽屉看完整链路 */
const columnsWithDetail = computed<DataTableColumns<Row>>(() => [
  ...columns.value,
  {
    title: "",
    key: "__detail",
    width: 70,
    fixed: "right" as const,
    render: (r) =>
      h(NButton, { size: "tiny", quaternary: true, onClick: () => openDetail(r) }, { default: () => t("requestLogs.detail") })
  }
]);

const scrollX = computed(() => tableScrollX(columnsWithDetail.value as any));
/* 同运行日志：内高固定，表格自己滚 */
const tableMaxH = useTableHeight(340);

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

      <n-skeleton v-if="loading && !rows.length" text :repeat="5" style="margin-top: 6px;" />
      <n-spin v-else-if="loading && !rows.length" style="display: block; margin: 30px auto" />
      <n-empty v-else-if="!rows.length" :description="t('requestLogs.empty')" style="padding: 30px 0" />

      <n-data-table data-tour="logs-table"
        v-else-if="!isMobile"
        :columns="columnsWithDetail"
        :data="rows"
        :bordered="false"
        size="small"
        :row-key="(r: Row) => r.id"
        :max-height="tableMaxH"
        :scroll-x="scrollX"
      />

      <!-- 窄屏：一行一张卡，别指望横着滑。列表必须限高自己滚 ——
           一页 100 条卡片会把整个文档拉长十几屏 -->
      <n-space v-else vertical :size="8" class="req-mobile-list" :style="{ maxHeight: tableMaxH + 'px' }">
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

    <!-- 详情抽屉放在页面末尾：塞进 v-if 链中间会破坏相邻关系 -->
    <request-detail v-model:show="detailShow" :id="detailId" />
  </div>
</template>
