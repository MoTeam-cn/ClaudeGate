<script setup lang="ts">
import { h, onMounted, ref } from "vue";
import { NButton, NCard, NDataTable, NInput, NSelect, NSpace, NTag, useMessage } from "naive-ui";
import type { DataTableColumns } from "naive-ui";
import { getRaw, errText } from "../api/client";

interface Row { id: number; ts: number; level: string; scope: string | null; message: string; detail: string | null }

const message = useMessage();
const rows = ref<Row[]>([]);
const total = ref(0);
const loading = ref(false);
const page = ref(1);
const pageSize = 100;
const level = ref<string | null>(null);
const search = ref("");

async function load(): Promise<void> {
  loading.value = true;
  try {
    const q: Record<string, unknown> = { limit: pageSize, offset: (page.value - 1) * pageSize };
    if (level.value) q.level = level.value;
    if (search.value.trim()) q.search = search.value.trim();
    const r = await getRaw<{ rows: Row[]; total: number }>("/logs/runtime", q);
    rows.value = r.rows;
    total.value = r.total;
  } catch (e) {
    message.error("读取运行日志失败：" + errText(e));
  } finally {
    loading.value = false;
  }
}

function levelType(l: string): "default" | "info" | "warning" | "error" {
  if (l === "error") return "error";
  if (l === "warn") return "warning";
  if (l === "debug") return "default";
  return "info";
}

const columns: DataTableColumns<Row> = [
  {
    title: "时间", key: "ts", width: 150,
    render: (r) => new Date(r.ts).toLocaleTimeString("zh-CN", { hour12: false })
  },
  {
    title: "级别", key: "level", width: 80,
    render: (r) => h(NTag, { size: "small", type: levelType(r.level) }, { default: () => r.level })
  },
  { title: "域", key: "scope", width: 100 },
  { title: "内容", key: "message", minWidth: 400, ellipsis: { tooltip: true } }
];

onMounted(load);
</script>

<template>
  <div class="cg-page-head">
    <span class="cg-page-head__title">运行日志</span>
    <span class="cg-page-head__sub">网关自己的日志（共 {{ total }} 条）</span>
  </div>

  <n-card size="small">
    <template #header>
      <n-space align="center">
        <n-select v-model:value="level" style="width: 130px;" clearable placeholder="全部级别"
          :options="[{label:'debug',value:'debug'},{label:'info',value:'info'},{label:'warn',value:'warn'},{label:'error',value:'error'}]"
          @update:value="page = 1; load()" />
        <n-input v-model:value="search" placeholder="搜内容" style="width: 200px;"
          @keyup.enter="page = 1; load()" />
        <n-button size="small" @click="page = 1; load()">查询</n-button>
        <n-button size="small" quaternary @click="load">刷新</n-button>
      </n-space>
    </template>
    <n-data-table :columns="columns" :data="rows" :loading="loading" :bordered="false" size="small"
      :row-key="(r: Row) => r.id" />
    <div style="margin-top: 12px; display: flex; justify-content: flex-end;">
      <n-pagination v-model:page="page" :page-size="pageSize" :item-count="total" @update:page="load" />
    </div>
  </n-card>
</template>
