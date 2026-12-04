<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import {
  NAlert, NButton, NCard, NDescriptions, NDescriptionsItem, NForm, NFormItem,
  NInputNumber, NSelect, NSpin, NSwitch, NTabPane, NTabs, NTag
} from "naive-ui";

import SecretModal from "../components/SecretModal.vue";
import { useAction, useAsync } from "../composables/useAsync";
import { dialogBox } from "../ui";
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

/**
 * 设置。
 *
 * 分成三个 tab：守卫策略 / 日志 / 系统（管理员密钥 + 模型目录）。
 * 之前六张卡片平铺，找一项要滚一整屏 —— 分组之后每一项都在两三行之内。
 * 保存条吸在底部，改了哪个 tab 都能就地保存。
 */
const { t } = useI18n();
const { isBusy, exec } = useAction();
const dialog = dialogBox.api;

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

async function load(): Promise<void> {
  const r = await run();
  if (!r) return;
  form.value = r.s;
  keyInfo.value = r.k;
  models.value = r.m;
}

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

function resetAdminKey(): void {
  dialog.warning({
    title: t("settings.resetKey"),
    content: t("settings.resetKeyConfirm"),
    positiveText: t("common.confirm"),
    negativeText: t("common.cancel"),
    onPositiveClick: async () => {
      const r = await exec("resetKey", () => post<{ key: string }>("/admin/key/reset"));
      if (r.ok && r.value) {
        newKey.value = { show: true, value: r.value.key };
        await load();
      }
    }
  });
}

async function refreshModels(): Promise<void> {
  const r = await exec("models", () => post("/models/refresh"), { success: "settings.modelsRefreshed" });
  if (r.ok) await load();
}

onMounted(() => void load());
</script>

<template>
  <div class="page">
    <n-alert v-if="error" type="error" :bordered="false">{{ error }}</n-alert>

    <n-spin :show="loading">
      <n-card size="small">
        <n-tabs type="line" animated>
          <!-- 守卫策略 -->
          <n-tab-pane name="guard" :tab="t('settings.guardTitle')">
            <n-form label-placement="left" label-width="150" :show-feedback="false" style="max-width: 620px;">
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
          </n-tab-pane>

          <!-- 日志 -->
          <n-tab-pane name="logs" :tab="t('settings.logsTitle')">
            <n-form label-placement="left" label-width="150" :show-feedback="false" style="max-width: 620px;">
              <n-form-item :label="t('settings.retention')">
                <n-input-number v-model:value="form.logRetentionDays" :min="1" :max="3650" style="width: 180px;" />
              </n-form-item>
              <n-form-item :label="t('settings.runtimeMax')">
                <n-input-number v-model:value="form.runtimeLogMax" :min="100" :max="1000000" style="width: 180px;" />
              </n-form-item>
            </n-form>
            <div class="dim" style="font-size: 12.5px; margin-top: 4px;">{{ t("settings.logsHint") }}</div>
          </n-tab-pane>

          <!-- 系统：管理员密钥 + 模型目录 -->
          <n-tab-pane name="system" :tab="t('settings.adminKeyTitle')">
            <div class="stack">
              <n-descriptions v-if="keyInfo" :column="1" label-placement="left" size="small" bordered>
                <n-descriptions-item :label="t('settings.keyFile')">
                  <span class="mono">{{ keyInfo.keyFile }}</span>
                </n-descriptions-item>
                <n-descriptions-item :label="t('settings.fingerprint')">
                  <span class="mono dim">{{ keyInfo.masterFingerprint }}</span>
                </n-descriptions-item>
                <n-descriptions-item :label="t('settings.envMirrored')">
                  <n-tag size="small" :bordered="false" :type="keyInfo.envMirrored ? 'success' : 'default'">
                    {{ keyInfo.envMirrored ? t("common.enabled") : t("common.disabled") }}
                  </n-tag>
                </n-descriptions-item>
              </n-descriptions>

              <div class="row">
                <n-button size="small" type="warning" :loading="isBusy('resetKey')" @click="resetAdminKey">
                  {{ t("settings.resetKey") }}
                </n-button>
              </div>

              <n-card size="small" :title="t('settings.modelsTitle')" embedded>
                <div class="row">
                  <n-tag size="small" :bordered="false">{{ models?.source ?? "—" }}</n-tag>
                  <span class="dim" style="font-size: 12.5px;">{{ t("settings.modelCount") }} {{ models?.count ?? 0 }}</span>
                  <div class="spacer" />
                  <n-button size="tiny" :loading="isBusy('models')" @click="refreshModels">
                    {{ t("settings.refreshModels") }}
                  </n-button>
                </div>
                <n-alert v-if="models?.error" type="warning" :bordered="false" style="margin-top: 10px; font-size: 12px;">
                  {{ models.error }}
                </n-alert>
              </n-card>
            </div>
          </n-tab-pane>
        </n-tabs>
      </n-card>

      <!-- 吸底保存条：切到哪个 tab 都能就地保存 -->
      <div class="action-bar">
        <span class="dim" style="font-size: 12.5px;">{{ t("settings.savedHint") }}</span>
        <div class="spacer" />
        <n-button size="small" :loading="loading" @click="load">{{ t("common.refresh") }}</n-button>
        <n-button size="small" type="primary" :loading="isBusy('save')" @click="save">{{ t("common.save") }}</n-button>
      </div>
    </n-spin>

    <secret-modal
      v-model:show="newKey.show"
      :title="t('settings.newKeyTitle')"
      :hint="t('settings.newKeyHint')"
      :value="newKey.value"
    />
  </div>
</template>
