<script setup lang="ts">
import { h, onMounted, ref } from "vue";
import {
  NButton, NCard, NDataTable, NInput, NSelect, NSpace, NTag, NText, useMessage
} from "naive-ui";
import type { DataTableColumns } from "naive-ui";
import { getRaw, errText } from "../api/client";

interface Row {
  id: string; ts: number; clientIp: string | null; apiKeyName: string | null;
  protocol: string | null; method: string | null; path: string | null;
  model: string | null; upstreamModel: string | null;
  accountLabel: string | null; status: number | null; outcome: string;
  blockReason: string | null; blockDetail: string | null;
  durationMs: number | null; stream: boolean;
  promptTokens: number; completionTokens: number;
  cacheCreationTokens: number; cacheReadTokens: number;
  errorMessage: string | null; userAgent: string | null;
}

const message = useMessage();
const rows = ref<Row[]>([]);
const total = ref(0);
const loading = ref(false);
const page = ref(1);
const pageSize = 30;
const outcome = ref<string | null>(null);
const search = ref("");

async function load(): Promise<void> {
  loading.value = true;
  try {
    const q: Record<string, unknown> = { limit: pageSize, offset: (page.value - 1) * pageSize };
    if (outcome.value) q.outcome = outcome.value;
    if (search.value.trim()) q.search = search.value.trim();
    const r = await getRaw<{ rows: Row[]; total: number }>("/logs/requests", q);
    rows.value = r.rows;
    total.value = r.total;
  } catch (e) {
    message.error("读取日志失败：" + errText(e));
  } finally {
    loading.value = false;
  }
}

function outcomeTag(o: string): "success" | "warning" | "error" | "default" {
  if (o === "ok") return "success";
  if (o === "blocked") return "warning";
  if (o === "error") return "error";
  return "default";
}

const columns: DataTableColumns<Row> = [
  {
    title: "时间", key: "ts", width: 150,
    render: (r) => h(NText, { depth: 3, style: "font-size:12px" }, {
      default: () => new Date(r.ts).toLocaleString("zh-CN", { hour12: false })
    })
  },
  {
    title: "结果", key: "outcome", width: 90,
    render: (r) => h(NTag, { size: "small", type: outcomeTag(r.outcome) }, { default: () => r.outcome })
  },
  { title: "状态码", key: "status", width: 80 },
  { title: "模型", key: "model", minWidth: 160, ellipsis: { tooltip: true } },
  {
    title: "账号", key: "accountLabel", width: 130,
    render: (r) => h(NText, { depth: 2 }, { default: () => r.accountLabel || "—" })
  },
  {
    title: "Key", key: "apiKeyName", width: 120,
    render: (r) => h(NText, { depth: 2 }, { default: () => r.apiKeyName || "—" })
  },
  {
    title: "token", key: "tokens", width: 150,
    render: (r) => h(NText, { depth: 3, style: "font-size:12px" }, {
      default: () => "入 " + r.promptTokens + " / 出 " + r.completionTokens
    })
  },
  {
    title: "耗时", key: "durationMs", width: 90,
    render: (r) => h(NText, { depth: 3, style: "font-size:12px" },
      { default: () => (r.durationMs === null ? "—" : r.durationMs + " ms") })
  },
  {
    title: "错误", key: "errorMessage", minWidth: 180, ellipsis: { tooltip: true },
    render: (r) => h(NText, { type: "error", style: "font-size:12px" },
      { default: () => r.errorMessage || r.blockReason || "" })
  }
];

onMounted(load);
</script>

<template>
  <div class="cg-page-head">
    <span class="cg-page-head__title">请求日志</span>
    <span class="cg-page-head__sub">每次转发的结果（共 {{ total }} 条）</span>
  </div>

  <n-card size="small">
    <template #header>
      <n-space align="center">
        <n-select
          v-model:value="outcome" style="width: 140px;" clearable placeholder="全部结果"
          :options="[{label:'ok',value:'ok'},{label:'blocked',value:'blocked'},{label:'error',value:'error'}]"
          @update:value="page = 1; load()"
        />
        <n-input v-model:value="search" placeholder="搜模型 / 账号 / Key" style="width: 200px;"
          @keyup.enter="page = 1; load()" />
        <n-button size="small" @click="page = 1; load()">查询</n-button>
      </n-space>
    </template>
    <n-data-table :columns="columns" :data="rows" :loading="loading" :bordered="false" size="small"
      :row-key="(r: Row) => r.id" />
    <div style="margin-top: 12px; display: flex; justify-content: flex-end;">
      <n-pagination v-model:page="page" :page-size="pageSize" :item-count="total" @update:page="load" />
    </div>
  </n-card>
</template>
