<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import {
  NAlert, NButton, NCard, NForm, NFormItem, NGi, NGrid, NInputNumber, NPopconfirm,
  NSelect, NSpace, NSpin, NSwitch, NTag, NText
} from "naive-ui";

import PageHeader from "../components/PageHeader.vue";
import SecretModal from "../components/SecretModal.vue";
import { useAction, useAsync } from "../composables/useAsync";
import { get, post } from "../api/client";

interface Settings {
  guardMode: string;
  stegoMode: string;
  reqIdInResponse: string;
  injectMissing: boolean;
  logRetentionDays: number;
  runtimeLogMax: number;
}

interface KeyInfo { keyFile: string; envFile: string; envMirrored: boolean; masterFingerprint: string }
interface ModelsStatus { source?: string; count?: number; error?: string | null }

const { t } = useI18n();
const { isBusy, exec } = useAction();

const form = ref<Settings>({
  guardMode: "strict", stegoMode: "block", reqIdInResponse: "error",
  injectMissing: false, logRetentionDays: 14, runtimeLogMax: 20000
});
const keyInfo = ref<KeyInfo | null>(null);
const models = ref<ModelsStatus | null>(null);

const { loading, error, run } = useAsync(async () => {
  const s = await get<Settings>("/settings");
  const k = await get<KeyInfo>("/admin/key");
  const m = await get<ModelsStatus>("/models");
  return { s, k, m };
});

const load = async (): Promise<void> => {
  const r = await run();
  if (!r) return;
  form.value = r.s;
  keyInfo.value = r.k;
  models.value = r.m;
};

const guardOptions = computed(() => [
  { label: t("settings.guardStrict"), value: "strict" },
  { label: t("settings.guardLenient"), value: "lenient" },
  { label: t("settings.guardOff"), value: "off" }
]);
const stegoOptions = computed(() => [
  { label: t("settings.stegoBlock"), value: "block" },
  { label: t("settings.stegoStrip"), value: "strip" },
  { label: t("settings.stegoLog"), value: "log" },
  { label: t("settings.stegoOff"), value: "off" }
]);
const reqIdOptions = computed(() => [
  { label: t("settings.reqIdError"), value: "error" },
  { label: t("settings.reqIdAlways"), value: "always" },
  { label: t("settings.reqIdOff"), value: "off" }
]);

async function save(): Promise<void> {
  const r = await exec("save", () => post("/settings", form.value), { success: "settings.savedHint" });
  if (r.ok) await load();
}

const newKey = ref({ show: false, value: "" });

async function resetAdminKey(): Promise<void> {
  const r = await exec("resetKey", () => post<{ key: string }>("/admin/key/reset"));
  if (r.ok && r.value) {
    newKey.value = { show: true, value: r.value.key };
    await load();
  }
}

async function refreshModels(): Promise<void> {
  const r = await exec("models", () => post("/models/refresh"), { success: "settings.modelsRefreshed" });
  if (r.ok) await load();
}

onMounted(() => void load());
</script>

<template>
  <page-header :title="t('settings.title')" :subtitle="t('settings.subtitle')" :loading="loading" :error="!!error" />

  <n-spin :show="loading">
    <n-grid :cols="2" :x-gap="12" :y-gap="12" responsive="screen" item-responsive>
      <n-gi>
        <n-card :title="t('settings.guardTitle')" size="small">
          <n-form label-placement="left" label-width="130">
            <n-form-item :label="t('settings.guardMode')">
              <n-select v-model:value="form.guardMode" :options="guardOptions" />
            </n-form-item>
            <n-form-item :label="t('settings.stegoMode')">
              <n-select v-model:value="form.stegoMode" :options="stegoOptions" />
            </n-form-item>
            <n-form-item :label="t('settings.reqId')">
              <n-select v-model:value="form.reqIdInResponse" :options="reqIdOptions" />
            </n-form-item>
            <n-form-item :label="t('settings.injectMissing')">
              <n-switch v-model:value="form.injectMissing" />
            </n-form-item>
          </n-form>
        </n-card>
      </n-gi>

      <n-gi>
        <n-card :title="t('settings.logsTitle')" size="small">
          <n-form label-placement="left" label-width="130">
            <n-form-item :label="t('settings.retention')">
              <n-input-number v-model:value="form.logRetentionDays" :min="1" :max="3650" />
            </n-form-item>
            <n-form-item :label="t('settings.runtimeMax')">
              <n-input-number v-model:value="form.runtimeLogMax" :min="100" :max="1000000" />
            </n-form-item>
          </n-form>
          <n-alert type="info" :bordered="false" style="font-size: 12px;">{{ t('settings.logsHint') }}</n-alert>
        </n-card>
      </n-gi>

      <n-gi>
        <n-card :title="t('settings.adminKeyTitle')" size="small">
          <n-space vertical size="small">
            <n-text depth="3" style="font-size: 12px;">{{ t('settings.keyFile') }}: {{ keyInfo?.keyFile }}</n-text>
            <n-text depth="3" style="font-size: 12px;">{{ t('settings.fingerprint') }}: {{ keyInfo?.masterFingerprint }}</n-text>
            <n-text v-if="keyInfo?.envMirrored" depth="3" style="font-size: 12px;">
              {{ t('settings.envMirrored', { file: keyInfo?.envFile }) }}
            </n-text>
            <n-popconfirm @positive-click="resetAdminKey">
              <template #trigger>
                <n-button size="small" type="warning" :loading="isBusy('resetKey')">{{ t('settings.resetKey') }}</n-button>
              </template>
              {{ t('settings.resetKeyConfirm') }}
            </n-popconfirm>
          </n-space>
        </n-card>
      </n-gi>

      <n-gi>
        <n-card :title="t('settings.modelsTitle')" size="small">
          <n-space vertical size="small">
            <n-space size="small" align="center">
              <n-tag size="small" type="info">{{ models?.source || t('common.none') }}</n-tag>
              <n-tag size="small">{{ t('settings.modelCount', { n: models?.count ?? 0 }) }}</n-tag>
            </n-space>
            <n-text v-if="models?.error" type="error" style="font-size: 12px;">{{ models.error }}</n-text>
            <n-button size="small" :loading="isBusy('models')" @click="refreshModels">
              {{ t('settings.refreshModels') }}
            </n-button>
          </n-space>
        </n-card>
      </n-gi>
    </n-grid>

    <div style="margin-top: 16px;">
      <n-button type="primary" :loading="isBusy('save')" @click="save">{{ t('common.save') }}</n-button>
    </div>
  </n-spin>

  <secret-modal
    v-model:show="newKey.show"
    :title="t('settings.newKeyTitle')"
    :hint="t('settings.newKeyHint')"
    :value="newKey.value"
  />
</template>
