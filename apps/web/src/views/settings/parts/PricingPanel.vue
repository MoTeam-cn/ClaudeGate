<script setup lang="ts">
import { computed, h, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import {
  NAlert, NButton, NCollapseItem, NDataTable, NInput, NInputNumber, NSpace, NTag
} from "naive-ui";
import type { DataTableColumns } from "naive-ui";

import { get, post } from "@/api/client";
import { useAction, useAsync } from "@/composables/useAsync";
import { dialogBox, toast } from "@/ui";
import { fmtTime } from "@/utils/format";

/**
 * 设置 → 定价。
 *
 * 四件事：看当前生效的价从哪来、改价格源、逐个模型覆盖、手工粘贴导入。
 * 覆盖值存在 settings 里，所以「同步」永远不会冲掉你手改的那几个数。
 */
interface ModelPrice {
  id: string;
  label: string;
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite5m?: number;
  cacheWrite1h?: number;
}

interface PricingState {
  source: string;
  asOf: number | null;
  sourceUrl: string;
  models: number;
  overrides: number;
  lastFetchAt: number | null;
  lastError: string | null;
  stale: boolean;
}

const { t } = useI18n();

/** override / cached / compiled 三个来源值上屏前翻成人话 */
function sourceText(s: string): string {
  if (s === "override") return t("settings.pricingSourceOverride");
  if (s === "cached") return t("settings.pricingSourceCached");
  if (s === "compiled" || s === "builtin") return t("settings.pricingSourceCompiled");
  return s;
}
const dialog = dialogBox.api;
const { isBusy, exec } = useAction();

const { data, run } = useAsync(() => get<{ state: PricingState; models: ModelPrice[] }>("/pricing"));
const state = computed(() => data.value?.state ?? null);
const overrides = ref<Record<string, { input: number; output: number }>>({});
const importText = ref("");

/** 覆盖值：面板自己记一份输入中的状态，失焦才提交 */
function setOverride(m: ModelPrice, field: "input" | "output", value: number | null): void {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return;
  overrides.value[m.id] = { ...(overrides.value[m.id] ?? { input: m.input, output: m.output }), [field]: value };
  void exec("price:" + m.id, () =>
    post("/pricing/set", { id: m.id, [field]: value }), { success: "settings.pricingSaved" }
  ).then((r) => {
    if (r.ok) void run({ silent: true });
  });
}

async function resetOne(id: string): Promise<void> {
  await post("/pricing/reset", { id });
  await run({ silent: true });
}

async function refreshNow(): Promise<void> {
  const r = await exec("pricing:refresh", () =>
    post<{ ok: boolean; error: string | null; notModified: boolean }>("/pricing/refresh", {}),
    { success: "settings.pricingSynced" }
  );
  if (r.ok) await run({ silent: true });
}

async function doImport(): Promise<void> {
  if (!importText.value.trim()) return;
  const r = await post<{ changed: number }>("/pricing/import", { json: importText.value });
  toast.success(t("settings.pricingImported", { n: (r as unknown as { changed: number }).changed }));
  importText.value = "";
  await run({ silent: true });
}

const columns = computed<DataTableColumns<ModelPrice>>(() => [
  { title: t("settings.pricingModel"), key: "label", minWidth: 200 },
  {
    title: t("settings.pricingInput"),
    key: "input",
    width: 150,
    render: (m) =>
      h(NInputNumber, {
        value: overrides.value[m.id]?.input ?? m.input,
        size: "tiny",
        min: 0,
        step: 0.01,
        onUpdateValue: (v) => setOverride(m, "input", v as number)
      })
  },
  {
    title: t("settings.pricingOutput"),
    key: "output",
    width: 150,
    render: (m) =>
      h(NInputNumber, {
        value: overrides.value[m.id]?.output ?? m.output,
        size: "tiny",
        min: 0,
        step: 0.01,
        onUpdateValue: (v) => setOverride(m, "output", v as number)
      })
  },
  {
    title: t("settings.pricingActions"),
    key: "act",
    width: 110,
    render: (m) =>
      h(
        NButton,
        { size: "tiny", quaternary: true, onClick: () => void resetOne(m.id) },
        { default: () => t("settings.pricingRestore") }
      )
  }
]);

onMounted(() => void run());
</script>

<template>
  <n-collapse-item :title="t('settings.pricingTitle')" name="pricing">
    <n-space vertical size="small">
      <div v-if="state" class="row" style="gap: 8px; flex-wrap: wrap; align-items: center">
        <n-tag size="small" :bordered="false" :type="state.stale ? 'warning' : 'default'">
          {{ t("settings.pricingSource") }}：{{ sourceText(state.source) }}
        </n-tag>
        <span class="cell-sub">
          {{ t("settings.pricingAsOf") }}：{{ state.asOf ? fmtTime(state.asOf, true) : "—" }}
          · {{ t("settings.pricingModels", { n: state.models }) }}
          <template v-if="state.overrides"> · {{ t("settings.pricingOverrides", { n: state.overrides }) }}</template>
        </span>
        <n-button size="tiny" :loading="isBusy('pricing:refresh')" @click="refreshNow">
          {{ t("settings.pricingSync") }}
        </n-button>
      </div>

      <n-alert v-if="state?.lastError" type="warning" :bordered="false" style="font-size: 12.5px">
        {{ state.lastError }}
      </n-alert>

      <n-data-table
        v-if="data"
        :columns="columns"
        :data="data.models"
        :row-key="(m) => m.id"
        :bordered="false"
        size="small"
        :max-height="320"
        :scroll-x="520"
        virtual-scroll
      />

      <n-input
        v-model:value="importText"
        type="textarea"
        :placeholder="t('settings.pricingImportHint')"
        :autosize="{ minRows: 3, maxRows: 6 }"
      />
      <n-button size="tiny" secondary @click="doImport">{{ t("settings.pricingImport") }}</n-button>

      <div class="cell-sub">{{ t("settings.pricingHint") }}</div>
    </n-space>
  </n-collapse-item>
</template>
