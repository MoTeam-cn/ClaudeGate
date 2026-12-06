<script setup lang="ts">
import { computed, h, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { NButton, NDataTable, NFormItem, NInput, NInputNumber, NSelect, NSpace } from "naive-ui";
import type { DataTableColumns } from "naive-ui";
import { dialogBox } from "@/ui";
import { useAction, useAsync } from "@/composables/useAsync";
import { get, post } from "@/api/client";

const emit = defineEmits<{ done: [] }>();
onMounted(() => { void loadHidden(); void loadLimits(); });
const { t } = useI18n();
const { isBusy, exec } = useAction();
const dialog = dialogBox.api;

/* ---------- 模型映射（上下文限制） ---------- */
interface LimitRow {
  id: string;
  label: string;
  family: string;
  hidden: boolean;
  context: number | null;
  maxOutput: number | null;
  effContext: number | null;
  effMaxOutput: number | null;
}
interface LimitsState {
  fallback: { context: number | null; maxOutput: number | null };
  models: LimitRow[];
  guard: string;
  headroom: number;
}
/** 隐藏模型：选中即对外不可见，保存后立刻重算对外清单 */
const allModels = ref<Array<{ id: string; label: string; hidden: boolean }>>([]);
const hiddenIds = ref<string[]>([]);

async function loadHidden(): Promise<void> {
  const c = await get<{ models?: Array<{ id: string; label: string; hidden: boolean }> }>("/models");
  allModels.value = c.models ?? [];
  hiddenIds.value = allModels.value.filter((m) => m.hidden).map((m) => m.id);
}

async function saveHidden(): Promise<void> {
  const r = await exec("hidden", () => post<{ count: number; total: number }>("/models/disable", { ids: hiddenIds.value }),
    { success: "settings.hiddenSaved" });
  if (r.ok) emit("done");
}

const modelPickOptions = computed(() =>
  allModels.value.map((m) => ({ label: m.label + "（" + m.id + "）", value: m.id }))
);

const limits = ref<LimitsState>({
  fallback: { context: null, maxOutput: null },
  models: [],
  guard: "",
  headroom: 0
});

async function loadLimits(): Promise<void> {
  const v = await post<LimitsState>("/models/limits/read");
  limits.value = v;
}

async function saveLimits(): Promise<void> {
  /* 只提交专门配过的项；没配的继续走 "*" 兜底，加新模型会自动继承 */
  const payload: Record<string, { context: number | null; maxOutput: number | null }> = {};
  const fb = limits.value.fallback;
  if (fb.context != null || fb.maxOutput != null) payload["*"] = { context: fb.context, maxOutput: fb.maxOutput };
  for (const m of limits.value.models) {
    if (m.context != null || m.maxOutput != null) payload[m.id] = { context: m.context, maxOutput: m.maxOutput };
  }
  const r = await exec("limits", () => post<LimitsState>("/models/limits", { limits: payload }), { success: "settings.limitsSaved" });
  if (r.ok && r.value) limits.value = r.value;
}

const limitColumns = computed<DataTableColumns<LimitRow>>(() => [
  {
    title: t("settings.limitsModel"),
    key: "label",
    minWidth: 200,
    render: (m) => h("div", { style: "min-width:0" }, [
      h("div", { class: "cell-line" }, h("span", { style: "font-weight:500" }, m.label)),
      h("div", { class: "cell-sub mono" }, m.id)
    ])
  },
  {
    title: t("settings.limitsContext"),
    key: "context",
    width: 170,
    render: (m) => h(NInputNumber, {
      value: m.context, size: "small", min: 1000, step: 1000, placeholder: String(m.effContext ?? ""),
      "onUpdate:value": (v: number | null) => (m.context = v)
    })
  },
  {
    title: t("settings.limitsOutput"),
    key: "maxOutput",
    width: 150,
    render: (m) => h(NInputNumber, {
      value: m.maxOutput, size: "small", min: 256, step: 256, placeholder: String(m.effMaxOutput ?? ""),
      "onUpdate:value": (v: number | null) => (m.maxOutput = v)
    })
  }
]);
</script>

<template>
<!-- 模型映射（上下文限制） -->
        <n-collapse-item :title="t('settings.limitsTitle')" name="limits">
          <template #header-extra>
            <n-tag size="tiny" :bordered="false" type="success">{{ t("settings.hotNow") }}</n-tag>
          </template>
          <n-space vertical :size="12">
            <div class="dim" style="font-size: 12px">{{ t("settings.limitsHint") }}</div>
            <div class="row" style="gap: 14px; align-items: flex-end">
              <div style="width: 190px">
                <div class="field-label">{{ t("settings.limitsFallback") }}</div>
                <n-input-number v-model:value="limits.fallback.context" size="small" :min="1000" :step="1000" style="width: 100%" />
              </div>
              <div style="width: 190px">
                <div class="field-label">{{ t("settings.limitsFallbackOut") }}</div>
                <n-input-number v-model:value="limits.fallback.maxOutput" size="small" :min="256" :step="256" style="width: 100%" />
              </div>
              <n-button size="small" type="primary" :loading="isBusy('limits')" @click="saveLimits">{{ t("common.save") }}</n-button>
            </div>
            <n-data-table
              :columns="limitColumns"
              :data="limits.models"
              :bordered="false"
              size="small"
              :max-height="320"
              :row-key="(m: LimitRow) => m.id"
            />
            <div style="border-top: 1px solid #1e222b; padding-top: 12px;">
              <div class="field-label">{{ t("settings.hiddenModels") }}</div>
              <div class="row" style="gap: 12px; align-items: flex-start;">
                <n-select
                  v-model:value="hiddenIds"
                  multiple
                  filterable
                  clearable
                  style="flex: 1 1 0;"
                  :options="modelPickOptions"
                  :placeholder="t('settings.hiddenModelsHint')"
                  :max-tag-count="4"
                />
                <n-button size="small" type="primary" :loading="isBusy('hidden')" @click="saveHidden">
                  {{ t("common.save") }}
                </n-button>
              </div>
              <div class="dim" style="font-size: 12px; margin-top: 6px;">{{ t("settings.hiddenModelsNote") }}</div>
            </div>
          </n-space>
        </n-collapse-item>
</template>
