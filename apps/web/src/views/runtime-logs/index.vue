<script setup lang="ts">
import { computed, h, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { NButton, NCard, NDataTable, NInput, NSelect, NSwitch, NTag, NTooltip } from "naive-ui";
import type { DataTableColumns } from "naive-ui";

import { useAsync } from "@/composables/useAsync";
import { useTableHeight } from "@/composables/useTableHeight";
import { useIsMobile } from "@/composables/useMedia";
import { fmtTime } from "@/utils/format";
import { get } from "@/api/client";

interface Row { id: number; ts: number; level: string; scope: string | null; message: string }

/**
 * 运行日志。
 *
 * 排序是「新的在上面」——排查问题时最后一次动作最相关。
 * 自动刷新默认关：日志页经常开着对照，自己跳来跳去很难受。
 */
const { t } = useI18n();

const page = ref(1);
const pageSize = ref(100);
const level = ref<string | null>(null);
const search = ref("");
/*
 * 默认不要 debug。
 *
 * 每个请求都会写几条 debug（user_id 改写、流式完成字节数、分类器往返），
 * 不挡掉的话这一页永远被它们刷屏，真正要紧的 warn / error 反而要往下翻。
 */
const showDebug = ref(false);

const { data, loading, error, run } = useAsync(() => {
  const q: Record<string, unknown> = { limit: pageSize.value, offset: (page.value - 1) * pageSize.value };
  if (level.value) q.level = level.value;
  q.minLevel = showDebug.value ? "debug" : "info";
  if (search.value.trim()) q.search = search.value.trim();
  return get<{ rows: Row[]; total: number }>("/logs/runtime", q);
});
const load = (silent = false): Promise<unknown> => run({ silent });
/**
 * 静默刷新（自动刷新那一路）也要有个看得见的状态，不然用户不知道活着没有。
 * 用一个独立的小标记：请求在飞就亮，回来就灭 —— 表格数据不闪，只有这颗点会呼吸。
 */
const syncing = ref(false);
const loadQuiet = async (): Promise<unknown> => {
  syncing.value = true;
  try {
    return await load(true);
  } finally {
    syncing.value = false;
  }
};

const rows = computed(() => data.value?.rows ?? []);
const total = computed(() => data.value?.total ?? 0);

/* ---------- 自动刷新 ---------- */
/* 默认开 5 秒自动刷新：运行日志就是拿来看「刚刚发生了什么」的 */
const auto = ref(true);
let timer: ReturnType<typeof setInterval> | null = null;

function stopAuto(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}

watch(auto, (on) => {
  stopAuto();
  if (on) timer = setInterval(() => void loadQuiet(), 5000);
});
onBeforeUnmount(stopAuto);
/* 挂载时就按当前开关状态把定时器支起来（默认是开的） */
onMounted(() => {
  if (auto.value) timer = setInterval(() => void loadQuiet(), 5000);
});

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

const levelOptions = computed(() => [
  { label: "error", value: "error" },
  { label: "warn", value: "warn" },
  { label: "info", value: "info" },
  { label: "debug", value: "debug" }
]);

const LEVEL_COLOR: Record<string, string> = {
  error: "#f87171",
  warn: "#fbbf24",
  info: "#5b8cff",
  debug: "#5d6779"
};

/** 级别本地化；未知级别原样显示，不吞信息 */
function levelText(l: string): string {
  if (l === "info") return t("runtimeLogs.levelInfo");
  if (l === "warn") return t("runtimeLogs.levelWarn");
  if (l === "error") return t("runtimeLogs.levelError");
  if (l === "debug") return t("runtimeLogs.levelDebug");
  return l;
}

const columns = computed<DataTableColumns<Row>>(() => [
  {
    title: t("runtimeLogs.colTime"),
    key: "ts",
    /* 固定居左：日志的时间列不该被横滑带走 */
    width: 150,
    fixed: "left" as const,
    render: (r) => h("span", { class: "mono dim" }, fmtTime(r.ts, true))
  },
  {
    title: t("runtimeLogs.colLevel"),
    key: "level",
    width: 92,
    render: (r) => h("div", { class: "cell-line" }, [
      h("span", {
        style: "width:6px;height:6px;border-radius:50%;flex:0 0 auto;background:" + (LEVEL_COLOR[r.level] ?? "#5d6779")
      }),
      h("span", { class: "mono", style: "color:" + (LEVEL_COLOR[r.level] ?? "#8b95a9") }, levelText(r.level))
    ])
  },
  {
    title: t("runtimeLogs.colScope"),
    key: "scope",
    width: 110,
    render: (r) => h(NTag, { size: "tiny", bordered: false }, { default: () => r.scope ?? "—" })
  },
  {
    title: t("runtimeLogs.colMessage"),
    key: "message",
    minWidth: 320,
    /* 单行截断，整句进 tooltip —— 行高才不会因为换行参差不齐 */
    ellipsis: { tooltip: true },
    render: (r) => h("span", { class: "mono" }, r.message)
  }
]);

/* 表格自己滚：几百条日志不该把整个文档拉长，顶栏吸顶和分页都跟着被推走 */
const tableMaxH = useTableHeight(360);
const isMobile = useIsMobile();

/**
 * 分页器。
 *
 * 窄屏上默认那套（总数 + 每页条数下拉 + 9 个页码 + 跳页框）放不下，
 * 会挤成两行或被卡片裁掉。手机上只留 5 个页码，条数与跳页收起来。
 */
const pagination = computed(() => ({
  page: page.value,
  pageSize: pageSize.value,
  itemCount: total.value,
  pageSlot: isMobile.value ? 5 : 9,
  size: isMobile.value ? ("small" as const) : ("medium" as const),
  showSizePicker: !isMobile.value,
  showQuickJumper: !isMobile.value,
  pageSizes: [50, 100, 200],
  prefix: isMobile.value ? undefined : () => t("common.total", { n: total.value })
}));

onMounted(() => void load());
</script>

<template>
  <div class="page">
    <n-card size="small">
      <!--
        筛选与刷新放在卡片正文里，不要放 #header-extra：
        这张卡没有 title，naive 就不会渲染卡片头，放在里面的控件等于消失
        （之前「查询按钮和自动刷新开关都看不到」就是这么来的）。
      -->
      <div class="log-bar">
        <n-space align="center" :size="8" :wrap="true">
          <n-select
        v-model:value="level"
        style="width: 130px"
        size="small"
        clearable
        :placeholder="t('runtimeLogs.allLevels')"
        :options="levelOptions"
        @update:value="requery"
      />
      <n-input
        v-model:value="search"
        style="width: 240px"
        size="small"
        clearable
        :placeholder="t('runtimeLogs.searchPlaceholder')"
        @keyup.enter="requery"
        @clear="requery"
      />
      <n-button size="small" :loading="loading" @click="requery">{{ t("common.query") }}</n-button>
          <n-button size="small" quaternary :loading="loading" @click="load(true)">{{ t("common.refresh") }}</n-button>
          <!-- 自动刷新进行中：一颗会呼吸的点，表格数据不闪 -->
          <span v-if="syncing" class="sync-dot" title="syncing" />
          <n-tooltip>
            <template #trigger>
              <n-space align="center" :size="6">
                <n-switch v-model:value="showDebug" size="small" @update:value="requery" />
                <span class="dim" style="font-size: 12.5px;">{{ t("runtimeLogs.showDebug") }}</span>
              </n-space>
            </template>
            {{ t("runtimeLogs.showDebugHint") }}
          </n-tooltip>
          <n-tooltip>
            <template #trigger>
              <n-space align="center" :size="6">
                <n-switch v-model:value="auto" size="small" />
                <span class="dim" style="font-size: 12.5px;">{{ t("runtimeLogs.auto") }}</span>
              </n-space>
            </template>
            {{ t("runtimeLogs.autoHint") }}
          </n-tooltip>
        </n-space>
      </div>

      <!-- 网络错误这类 alert 与筛选条之间留出呼吸空间 -->
      <n-alert v-if="error" type="error" :bordered="false" style="margin-top: 4px; margin-bottom: 12px;">{{ error }}</n-alert>

      <n-data-table
        remote
        :columns="columns"
        :data="rows"
        :loading="loading"
        :bordered="false"
        size="small"
        :row-key="(r: Row) => r.id"
        :pagination="pagination"
        :max-height="tableMaxH"
        :scroll-x="760"
        @update:page="onPage"
        @update:page-size="onPageSize"
      />
    </n-card>
  </div>
</template>
