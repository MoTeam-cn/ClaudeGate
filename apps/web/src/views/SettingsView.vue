<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import {
  NAlert, NButton, NCard, NDescriptions, NDescriptionsItem, NForm, NFormItem,
  NInputNumber, NSelect, NSkeleton, NSpace, NSwitch, NTag
} from "naive-ui";

import SecretModal from "../components/SecretModal.vue";
import { useAction, useAsync } from "../composables/useAsync";
import { backendVersion } from "../api/session";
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
 * 全部用组件库的标准用法：一张 n-card 一节，标题走 :title，操作走 #header-extra，
 * 表单项走 n-form + n-form-item（label-placement="left"）。
 * 不给组件库的类名叠自定义样式，也不自己搭栅格 —— 上一版那么干，节奏全乱了。
 *
 * 控件宽度靠自身的 style 限制，不让 select 在宽屏上拉成一条横幅。
 */
const { t } = useI18n();
const { isBusy, exec } = useAction();
const dialog = dialogBox.api;

const EMPTY: Settings = {
  guardMode: "strict", stegoMode: "block", reqIdInResponse: "error",
  injectMissing: false, logRetentionDays: 14, runtimeLogMax: 20000
};

const form = ref<Settings>({ ...EMPTY });
/** 载入时的快照，用来算「改了什么」 */
const loaded = ref<Settings | null>(null);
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
  form.value = { ...EMPTY, ...r.s };
  loaded.value = { ...form.value };
  keyInfo.value = r.k;
  models.value = r.m;
}

const KEYS = Object.keys(EMPTY) as Array<keyof Settings>;

const dirtyKeys = computed(() => {
  const base = loaded.value;
  if (!base) return [];
  return KEYS.filter((k) => form.value[k] !== base[k]);
});

function revert(): void {
  if (loaded.value) form.value = { ...loaded.value };
}

async function save(): Promise<void> {
  const patch: Record<string, unknown> = {};
  for (const k of dirtyKeys.value) patch[k] = form.value[k];
  const r = await exec("save", () => post("/settings", patch), { success: "settings.savedHint" });
  if (r.ok) await load();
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

async function pruneNow(): Promise<void> {
  const r = await exec("prune", () =>
    post("/logs/prune", { days: form.value.logRetentionDays, maxRows: form.value.runtimeLogMax }),
    { success: "settings.pruned" });
  if (r.ok) await load();
}

onMounted(() => void load());
</script>

<template>
  <div class="page">
    <n-alert v-if="error" type="error" :bordered="false">{{ error }}</n-alert>

    <n-card v-if="loading && !loaded" size="small"><n-skeleton height="260px" /></n-card>

    <template v-else-if="loaded">
      <!-- 说明 + 保存操作 -->
      <n-card size="small" :title="t('settings.sourceTitle')">
        <template #header-extra>
          <n-space align="center" :size="8">
            <n-tag size="small" :bordered="false" :type="dirtyKeys.length ? 'warning' : 'success'">
              {{ dirtyKeys.length ? t("settings.dirty", { n: dirtyKeys.length }) : t("settings.synced") }}
            </n-tag>
            <n-button size="small" quaternary :disabled="!dirtyKeys.length" @click="revert">
              {{ t("settings.revert") }}
            </n-button>
            <n-button size="small" type="primary" :disabled="!dirtyKeys.length" :loading="isBusy('save')" @click="save">
              {{ t("common.save") }}
            </n-button>
          </n-space>
        </template>
        <div class="dim" style="font-size: 12.5px;">{{ t("settings.sourceHint") }}</div>
      </n-card>

      <!-- 守卫与隐写 -->
      <n-card size="small" :title="t('settings.guardTitle')">
        <template #header-extra>
          <n-tag size="small" :bordered="false" type="success">{{ t("settings.hotNow") }}</n-tag>
        </template>
        <n-form label-placement="left" label-width="150" :show-feedback="false" size="small">
          <n-form-item :label="t('settings.guardMode')">
            <n-select v-model:value="form.guardMode" :options="guardOptions" style="width: 260px;" />
          </n-form-item>
          <n-form-item :label="t('settings.stegoMode')">
            <n-select v-model:value="form.stegoMode" :options="stegoOptions" style="width: 260px;" />
          </n-form-item>
          <n-form-item :label="t('settings.reqId')">
            <n-select v-model:value="form.reqIdInResponse" :options="reqIdOptions" style="width: 260px;" />
          </n-form-item>
          <n-form-item :label="t('settings.injectMissing')">
            <n-switch v-model:value="form.injectMissing" size="small" />
          </n-form-item>
        </n-form>
      </n-card>

      <!-- 日志 -->
      <n-card size="small" :title="t('settings.logsTitle')">
        <template #header-extra>
          <n-space align="center" :size="8">
            <n-tag size="small" :bordered="false">{{ t("settings.hotLater") }}</n-tag>
            <n-button size="small" :loading="isBusy('prune')" @click="pruneNow">{{ t("settings.pruneNow") }}</n-button>
          </n-space>
        </template>
        <n-form label-placement="left" label-width="150" :show-feedback="false" size="small">
          <n-form-item :label="t('settings.retention')">
            <n-input-number v-model:value="form.logRetentionDays" :min="1" :max="3650" style="width: 180px;" />
          </n-form-item>
          <n-form-item :label="t('settings.runtimeMax')">
            <n-input-number v-model:value="form.runtimeLogMax" :min="100" :max="1000000" style="width: 180px;" />
          </n-form-item>
        </n-form>
        <div class="dim" style="font-size: 12.5px;">{{ t("settings.logsHint") }}</div>
      </n-card>

      <!-- 管理员密钥 -->
      <n-card size="small" :title="t('settings.adminKeyTitle')">
        <template #header-extra>
          <n-space align="center" :size="8">
            <n-tag size="small" :bordered="false">{{ t("settings.hotReadonly") }}</n-tag>
            <n-button size="small" type="warning" :loading="isBusy('resetKey')" @click="resetAdminKey">
              {{ t("settings.resetKey") }}
            </n-button>
          </n-space>
        </template>
        <n-descriptions v-if="keyInfo" :column="1" label-placement="left" size="small" bordered>
          <n-descriptions-item :label="t('settings.keyFile')">
            <span class="mono">{{ keyInfo.keyFile }}</span>
          </n-descriptions-item>
          <n-descriptions-item :label="t('settings.fingerprint')">
            <span class="mono dim">{{ keyInfo.masterFingerprint || "—" }}</span>
          </n-descriptions-item>
          <n-descriptions-item :label="t('settings.envMirrored')">
            <n-tag size="small" :bordered="false" :type="keyInfo.envMirrored ? 'success' : 'default'">
              {{ keyInfo.envMirrored ? t("common.enabled") : t("common.disabled") }}
            </n-tag>
          </n-descriptions-item>
        </n-descriptions>
        <div class="dim" style="font-size: 12.5px; margin-top: 10px;">{{ t("settings.resetKeyHint") }}</div>
      </n-card>

      <!-- 模型目录 -->
      <n-card size="small" :title="t('settings.modelsTitle')">
        <template #header-extra>
          <n-space align="center" :size="8">
            <n-tag size="small" :bordered="false">{{ models?.source ?? "—" }}</n-tag>
            <n-button size="small" :loading="isBusy('models')" @click="refreshModels">
              {{ t("settings.refreshModels") }}
            </n-button>
          </n-space>
        </template>
        <n-descriptions :column="1" label-placement="left" size="small" bordered>
          <n-descriptions-item :label="t('settings.modelCount')">
            <span class="num">{{ models?.count ?? 0 }}</span>
          </n-descriptions-item>
          <n-descriptions-item :label="t('settings.modelsSource')">
            <span>{{ models?.source ?? "—" }}</span>
          </n-descriptions-item>
        </n-descriptions>
        <n-alert v-if="models?.error" type="warning" :bordered="false" style="margin-top: 10px; font-size: 12px;">
          {{ models.error }}
        </n-alert>
      </n-card>

      <!-- 关于 -->
      <n-card size="small" :title="t('settings.aboutTitle')">
        <n-descriptions :column="1" label-placement="left" size="small" bordered>
          <n-descriptions-item :label="t('settings.version')">
            <span class="mono">v{{ backendVersion || "—" }}</span>
          </n-descriptions-item>
        </n-descriptions>
      </n-card>
    </template>

    <secret-modal
      v-model:show="newKey.show"
      :title="t('settings.newKeyTitle')"
      :hint="t('settings.newKeyHint')"
      :value="newKey.value"
    />
  </div>
</template>
