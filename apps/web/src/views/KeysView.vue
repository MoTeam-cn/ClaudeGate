<script setup lang="ts">
import { computed, h, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import {
  NButton, NCard, NCheckbox, NDataTable, NForm, NFormItem, NInput, NInputNumber,
  NModal, NPopconfirm, NSelect, NSpace, NSwitch, NTag, NText
} from "naive-ui";
import type { DataTableColumns } from "naive-ui";

import PageHeader from "../components/PageHeader.vue";
import SecretModal from "../components/SecretModal.vue";
import { useAction, useAsync } from "../composables/useAsync";
import { get, post, patch, del } from "../api/client";

interface KeyRecord {
  id: string;
  name: string;
  keyPrefix: string;
  enabled: boolean;
  fingerprintMode: string;
  quotaEnabled: boolean;
  rateLimitPerMin: number;
  dailyRequestLimit: number;
  dailyTokenLimit: number;
  usageToday: { requests: number; tokens: number };
}

interface KeyForm {
  name: string;
  fingerprintMode: "claude_code" | "passthrough";
  quotaEnabled: boolean;
  rateLimitPerMin: number;
  dailyRequestLimit: number;
  dailyTokenLimit: number;
  allowedModels: string;
  allowedProtocols: string;
}

const { t } = useI18n();
const { data, loading, error, run } = useAsync(() => get<KeyRecord[]>("/keys"));
const load = (): Promise<unknown> => run();
const { isBusy, exec } = useAction();

const rows = computed(() => data.value ?? []);

/* ---------- 编辑 / 新建 ---------- */
const showEdit = ref(false);
const editing = ref<KeyRecord | null>(null);
const form = ref<KeyForm>(blankForm());

function blankForm(): KeyForm {
  return {
    name: "", fingerprintMode: "claude_code", quotaEnabled: false,
    rateLimitPerMin: 0, dailyRequestLimit: 0, dailyTokenLimit: 0,
    allowedModels: "", allowedProtocols: ""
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
    allowedModels: "",
    allowedProtocols: ""
  };
  showEdit.value = true;
}

const modeOptions = computed(() => [
  { label: t("keys.modeClaudeCode"), value: "claude_code" },
  { label: t("keys.modePassthrough"), value: "passthrough" }
]);

/* 明文只出现一次 —— 三处共用同一个弹窗 */
const secret = ref({ show: false, value: "" });

/**
 * 保存。
 * 关键点：用 exec 的 ok 判断成败，不是看返回值 —— 编辑走 PATCH 本来就回 null，
 * 早先按 null 判就会把「成功」当成「失败」，弹窗一直不关。
 */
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

async function remove(k: KeyRecord): Promise<void> {
  const r = await exec("del:" + k.id, () => del("/keys/" + k.id), { success: "common.deleted" });
  if (r.ok) await load();
}

/* ---------- 表格 ---------- */
function quotaText(k: KeyRecord): string {
  if (!k.quotaEnabled) return t("keys.unlimited");
  const parts: string[] = [];
  if (k.rateLimitPerMin) parts.push(t("keys.perMin", { n: k.rateLimitPerMin }));
  if (k.dailyRequestLimit) parts.push(t("keys.perDay", { n: k.dailyRequestLimit }));
  if (k.dailyTokenLimit) parts.push(t("keys.tokensPerDay", { n: k.dailyTokenLimit }));
  return parts.length ? parts.join(" · ") : t("keys.unlimited");
}

const columns = computed<DataTableColumns<KeyRecord>>(() => [
  { title: t("keys.colName"), key: "name", minWidth: 130 },
  {
    title: t("keys.colPrefix"), key: "keyPrefix", minWidth: 210,
    render: (k) => h("span", { class: "cg-mono" }, k.keyPrefix)
  },
  {
    title: t("keys.colFingerprint"), key: "fingerprintMode", width: 130,
    render: (k) => h(NTag, { size: "small", type: k.fingerprintMode === "passthrough" ? "default" : "info" }, {
      default: () => (k.fingerprintMode === "passthrough" ? t("keys.fingerprintPassthrough") : t("keys.fingerprintClaudeCode"))
    })
  },
  {
    title: t("keys.colToday"), key: "usageToday", width: 150,
    render: (k) => h(NText, { depth: 3, style: "font-size:12px" }, {
      default: () => k.usageToday.requests + " / " + k.usageToday.tokens
    })
  },
  {
    title: t("keys.colQuota"), key: "quota", width: 190,
    render: (k) => h(NText, { depth: 3, style: "font-size:12px" }, { default: () => quotaText(k) })
  },
  {
    title: t("keys.colEnabled"), key: "enabled", width: 80,
    render: (k) => h(NSwitch, {
      value: k.enabled,
      size: "small",
      loading: isBusy("toggle:" + k.id),
      onUpdateValue: () => void toggle(k)
    })
  },
  {
    title: t("keys.colActions"), key: "act", width: 240, align: "right",
    render: (k) => h(NSpace, { justify: "end", size: "small" }, {
      default: () => [
        h(NButton, {
          size: "tiny",
          disabled: isBusy("reset:" + k.id) || isBusy("del:" + k.id),
          onClick: () => openEdit(k)
        }, { default: () => t("common.edit") }),
        h(NPopconfirm, { onPositiveClick: () => void resetSecret(k) }, {
          trigger: () => h(NButton, {
            size: "tiny",
            loading: isBusy("reset:" + k.id),
            disabled: isBusy("del:" + k.id)
          }, { default: () => t("keys.resetSecret") }),
          default: () => t("keys.resetConfirm")
        }),
        h(NPopconfirm, { onPositiveClick: () => void remove(k) }, {
          trigger: () => h(NButton, {
            size: "tiny",
            type: "error",
            loading: isBusy("del:" + k.id),
            disabled: isBusy("reset:" + k.id)
          }, { default: () => t("common.delete") }),
          default: () => t("keys.removeConfirm")
        })
      ]
    })
  }
]);

const saveKey = computed(() => (editing.value ? "save:" + editing.value.id : "create"));

onMounted(() => void load());
</script>

<template>
  <page-header :title="t('keys.title')" :subtitle="t('keys.subtitle')" :loading="loading" :error="!!error" />

  <n-card size="small">
    <template #header>
      <n-space align="center">
        <span>{{ t('keys.count', { n: rows.length }) }}</span>
        <n-button size="small" type="primary" @click="openCreate">{{ t('common.create') }}</n-button>
        <n-button size="small" quaternary @click="load">{{ t('common.refresh') }}</n-button>
      </n-space>
    </template>
    <n-data-table :columns="columns" :data="rows" :loading="loading" :bordered="false" size="small" />
  </n-card>

  <n-modal
    v-model:show="showEdit"
    preset="card"
    style="width: 520px;"
    :title="editing ? t('keys.editTitle') : t('keys.createTitle')"
  >
    <n-form label-placement="left" label-width="120">
      <n-form-item :label="t('keys.name')">
        <n-input v-model:value="form.name" :placeholder="t('keys.namePlaceholder')" />
      </n-form-item>
      <n-form-item :label="t('keys.fingerprintMode')">
        <n-select v-model:value="form.fingerprintMode" :options="modeOptions" />
      </n-form-item>
      <n-form-item :label="t('keys.rateLimit')">
        <n-input-number v-model:value="form.rateLimitPerMin" :min="0" />
      </n-form-item>
      <n-form-item :label="t('keys.dailyRequests')">
        <n-input-number v-model:value="form.dailyRequestLimit" :min="0" />
      </n-form-item>
      <n-form-item :label="t('keys.dailyTokens')">
        <n-input-number v-model:value="form.dailyTokenLimit" :min="0" />
      </n-form-item>
      <n-form-item :label="t('keys.quotaEnabled')">
        <n-checkbox v-model:checked="form.quotaEnabled" />
      </n-form-item>
      <n-form-item :label="t('keys.allowedModels')">
        <n-input v-model:value="form.allowedModels" :placeholder="t('keys.allowedModelsPlaceholder')" />
      </n-form-item>
      <n-form-item :label="t('keys.allowedProtocols')">
        <n-input v-model:value="form.allowedProtocols" :placeholder="t('keys.allowedProtocolsPlaceholder')" />
      </n-form-item>
    </n-form>
    <template #footer>
      <n-space justify="end">
        <n-button :disabled="isBusy(saveKey)" @click="showEdit = false">{{ t('common.cancel') }}</n-button>
        <!-- 只在这一个键上转圈，别被同一页其它操作带着转 -->
        <n-button type="primary" :loading="isBusy(saveKey)" @click="save">{{ t('common.save') }}</n-button>
      </n-space>
    </template>
  </n-modal>

  <secret-modal
    v-model:show="secret.show"
    :title="t('keys.newSecretTitle')"
    :hint="t('keys.newSecretHint')"
    :value="secret.value"
  />
</template>
