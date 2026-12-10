<script setup lang="ts">
import { computed, h, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import {
  NButton, NCard, NCheckbox, NDataTable, NDropdown, NForm,
  NModal,
  NFormItem, NInput, NInputNumber, NSelect, NSpace, NSwitch, NTag
} from "naive-ui";
import type { DataTableColumns } from "naive-ui";

import SecretModal from "@/components/SecretModal.vue";
import { useAction, useAsync } from "@/composables/useAsync";
import { useIsMobile } from "@/composables/useMedia";
import { dialogBox } from "@/ui";
import { buildKeysColumns } from "./use-keys-columns";
import type { KeyRecord, KeyForm, CatalogModel, Catalog } from "./types";
import { get, post, patch, del } from "@/api/client";

/**
 * API Key。
 *
 * 明文只出现一次，所以「新建」和「重置」共用同一个展示弹窗。
 * 行内只放一个开关（最常用），其余收进「⋯」。
 */
const { t } = useI18n();
const isMobile = useIsMobile();
const { data, loading, error, run } = useAsync(() => get<KeyRecord[]>("/keys"));
const load = (): Promise<unknown> => run();
const { isBusy, exec } = useAction();
const dialog = dialogBox.api;

const rows = computed(() => data.value ?? []);
const secret = ref({ show: false, value: "" });

/* ---------- 新建 / 编辑 ---------- */
/* 允许模型的下拉要说人话，所以顺手把目录拉一次；拉不到就退回空列表，不影响存别的字段 */
const catalog = ref<Catalog | null>(null);

const showEdit = ref(false);
const editing = ref<KeyRecord | null>(null);
const form = ref<KeyForm>(blankForm());

function blankForm(): KeyForm {
  return {
    name: "", fingerprintMode: "claude_code", quotaEnabled: false,
    rateLimitPerMin: 0, dailyRequestLimit: 0, dailyTokenLimit: 0,
    allowedModels: [], allowedProtocols: []
  };
}

function openCreate(): void {
  editing.value = null;
  form.value = blankForm();
  showEdit.value = true;
}

function openEdit(k: KeyRecord): void {
  editing.value = k;
  form.value = {
    name: k.name,
    fingerprintMode: k.fingerprintMode === "passthrough" ? "passthrough" : "claude_code",
    quotaEnabled: k.quotaEnabled,
    rateLimitPerMin: k.rateLimitPerMin,
    dailyRequestLimit: k.dailyRequestLimit,
    dailyTokenLimit: k.dailyTokenLimit,
    allowedModels: [...(k.allowedModels ?? [])],
    allowedProtocols: [...(k.allowedProtocols ?? [])]
  };
  showEdit.value = true;
}

/* 协议：core 里 Protocol 只有 anthropic / openai 对用户可用，admin 是面板自己、other 兜底 */
const protocolOptions = computed(() => [
  { label: "Anthropic（/v1/messages）", value: "anthropic" },
  { label: "OpenAI（/v1/chat/completions）", value: "openai" }
]);

/* 模型清单来自 catalog，隐藏的模型不给选 */
const modelOptions = computed(() =>
  (catalog.value?.models ?? [])
    .filter((m) => !m.hidden)
    .map((m) => ({ label: m.label + "（" + m.id + "）", value: m.id }))
);

const modeOptions = computed(() => [
  { label: t("keys.modeClaudeCode"), value: "claude_code" },
  { label: t("keys.modePassthrough"), value: "passthrough" }
]);

/** 用 exec 的 ok 判断成败，不是看返回值 —— 编辑走 PATCH 本来就回 null */
async function save(): Promise<void> {
  const payload = { ...form.value, name: form.value.name.trim() || "key" };
  const key = editing.value ? "save:" + editing.value.id : "create";

  if (editing.value) {
    const r = await exec(key, () => patch("/keys/" + editing.value?.id, payload), { success: "common.saved" });
    if (r.ok) {
      showEdit.value = false;
      await load();
    }
    return;
  }

  const r = await exec(key, () => post<{ plaintext: string }>("/keys", payload), { success: "common.created" });
  if (r.ok && r.value) {
    secret.value = { show: true, value: r.value.plaintext };
    showEdit.value = false;
    await load();
  }
}

async function resetSecret(k: KeyRecord): Promise<void> {
  const r = await exec("reset:" + k.id, () => post<{ plaintext: string }>("/keys/" + k.id + "/reset"));
  if (r.ok && r.value) {
    secret.value = { show: true, value: r.value.plaintext };
    await load();
  }
}

async function toggle(k: KeyRecord): Promise<void> {
  const r = await exec("toggle:" + k.id, () => patch("/keys/" + k.id, { enabled: !k.enabled }));
  if (r.ok) await load();
}

function remove(k: KeyRecord): void {
  dialog.warning({
    title: t("common.delete"),
    content: t("keys.removeConfirm"),
    positiveText: t("common.delete"),
    negativeText: t("common.cancel"),
    onPositiveClick: async () => {
      const r = await exec("del:" + k.id, () => del("/keys/" + k.id), { success: "common.deleted" });
      if (r.ok) await load();
    }
  });
}

function quotaText(k: KeyRecord): string {
  if (!k.quotaEnabled) return t("keys.unlimited");
  const parts: string[] = [];
  if (k.rateLimitPerMin) parts.push(t("keys.perMin", { n: k.rateLimitPerMin }));
  if (k.dailyRequestLimit) parts.push(t("keys.perDay", { n: k.dailyRequestLimit }));
  if (k.dailyTokenLimit) parts.push(t("keys.tokensPerDay", { n: k.dailyTokenLimit }));
  return parts.length ? parts.join(" · ") : t("keys.unlimited");
}

const { columns } = buildKeysColumns({ t, isBusy, resetSecret, toggle, remove, quotaText, isMobile, openEdit });

/* 列宽加起来才是真实需要的宽度；写死数字在裁剪列之后会留一大片空白可滑 */
const scrollX = computed(() => columns.value.reduce((sum, c) => sum + Number((c as { width?: number }).width ?? 120), 0));

const saveKey = computed(() => (editing.value ? "save:" + editing.value.id : "create"));

async function loadCatalog(): Promise<void> {
  try {
    catalog.value = await get<Catalog>("/models");
  } catch {
    /* 目录拉不到不该挡住新建 Key —— 下拉空着就行 */
    catalog.value = null;
  }
}

onMounted(() => {
  void load();
  void loadCatalog();
});
</script>

<template>
  <div class="page">
    <n-card size="small" :title="t('keys.count', { n: rows.length })">
      <template #header-extra>
        <n-space align="center" :size="8">
          <n-button size="small" type="primary" data-tour="keys-add" @click="openCreate">{{ t("common.create") }}</n-button>
          <n-button size="small" quaternary :loading="loading" @click="load">{{ t("common.refresh") }}</n-button>
        </n-space>
      </template>

      <n-alert v-if="error" type="error" :bordered="false" style="margin-bottom: 10px;">{{ error }}</n-alert>

      <n-data-table
        :columns="columns"
        :data="rows"
        :loading="loading"
        :bordered="false"
        size="small"
        :row-key="(k: KeyRecord) => k.id"
        :scroll-x="scrollX"
      />
    </n-card>

    <n-modal
      v-model:show="showEdit"
      preset="card"
      style="width: 560px;"
      :title="editing ? t('keys.editTitle') : t('keys.createTitle')"
      :bordered="false"
    >
      <n-alert type="info" :bordered="false" style="margin-bottom: 14px;">{{ t("keys.formHint") }}</n-alert>

      <n-form label-placement="top" :show-feedback="false">
        <div class="row" style="gap: 12px; align-items: flex-start;">
          <n-form-item :label="t('keys.name')" style="flex: 1 1 0;">
            <n-input v-model:value="form.name" :placeholder="t('keys.namePlaceholder')" />
          </n-form-item>
          <n-form-item :label="t('keys.fingerprintMode')" style="flex: 1 1 0;">
            <n-select v-model:value="form.fingerprintMode" :options="modeOptions" />
          </n-form-item>
        </div>

        <n-form-item :label="t('keys.quotaEnabled')">
          <n-switch v-model:value="form.quotaEnabled" size="small" />
        </n-form-item>

        
        <div class="row" style="gap: 12px; align-items: flex-start;">
          <n-form-item :label="t('keys.rateLimit')" style="flex: 1 1 0;">
            <n-input-number v-model:value="form.rateLimitPerMin" :min="0" :disabled="!form.quotaEnabled" style="width: 100%;" />
          </n-form-item>
          <n-form-item :label="t('keys.dailyRequests')" style="flex: 1 1 0;">
            <n-input-number v-model:value="form.dailyRequestLimit" :min="0" :disabled="!form.quotaEnabled" style="width: 100%;" />
          </n-form-item>
        </div>
        <n-form-item :label="t('keys.dailyTokens')">
          <n-input-number v-model:value="form.dailyTokenLimit" :min="0" :disabled="!form.quotaEnabled" style="width: 100%;" />
        </n-form-item>
        <div class="row" style="gap: 12px; align-items: flex-start;">
          <n-form-item :label="t('keys.allowedModels')" style="flex: 1 1 0;">
            <n-select
              v-model:value="form.allowedModels"
              multiple
              filterable
              clearable
              :options="modelOptions"
              :placeholder="t('keys.allowedModelsPlaceholder')"
              :max-tag-count="2"
            />
          </n-form-item>
          <n-form-item :label="t('keys.allowedProtocols')" style="flex: 1 1 0;">
            <n-select
              v-model:value="form.allowedProtocols"
              multiple
              clearable
              :options="protocolOptions"
              :placeholder="t('keys.allowedProtocolsPlaceholder')"
            />
          </n-form-item>
        </div>
      </n-form>

      <div class="row" style="margin-top: 8px;">
        <div class="spacer" />
        <n-button :disabled="isBusy(saveKey)" @click="showEdit = false">{{ t("common.cancel") }}</n-button>
        <n-button type="primary" :loading="isBusy(saveKey)" @click="save">{{ t("common.save") }}</n-button>
      </div>
    </n-modal>

    <secret-modal
      v-model:show="secret.show"
      :title="t('keys.newSecretTitle')"
      :hint="t('keys.newSecretHint')"
      :value="secret.value"
    />
  </div>
</template>