<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import {
  NAlert, NButton, NCard, NCollapse, NCollapseItem, NDescriptions, NDescriptionsItem,
  NForm, NFormItem, NGrid, NGi, NInputNumber, NSelect, NSkeleton, NSwitch, NTag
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
 * 用折叠面板而不是平铺卡片：这里十来个开关，全摊开要滚两屏，
 * 而每次进来通常只改其中一项。常用的（守卫、日志）默认展开，其余收起。
 *
 * 改动是**攒着**的：底部出现「未保存 N 项」的操作条，可以整批还原或保存。
 * 之前每一项都是即时保存，改错了没有退路。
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
  /* 缺字段就退回默认值，别把 undefined 塞进表单 */
  form.value = { ...EMPTY, ...r.s };
  loaded.value = { ...form.value };
  keyInfo.value = r.k;
  models.value = r.m;
}

const KEYS = Object.keys(EMPTY) as Array<keyof Settings>;

/** 改了哪些项 */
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

/* ---------- 管理员密钥 ---------- */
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

/* ---------- 模型目录 ---------- */
async function refreshModels(): Promise<void> {
  const r = await exec("models", () => post("/models/refresh"), { success: "settings.modelsRefreshed" });
  if (r.ok) await load();
}

/* ---------- 立即清理日志 ---------- */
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
    <n-card v-if="loading && !loaded" size="small"><n-skeleton height="240px" /></n-card>

    <template v-else-if="loaded">
      <!-- 值从哪来：说明面板改的东西落在哪、和 .env 谁优先 -->
      <n-card size="small" :title="t('settings.sourceTitle')">
        <template #header-extra>
          <n-tag size="small" :bordered="false" :type="dirtyKeys.length ? 'warning' : 'success'">
            {{ dirtyKeys.length ? t("settings.dirty", { n: dirtyKeys.length }) : t("settings.synced") }}
          </n-tag>
        </template>
        <div class="dim" style="font-size: 12.5px;">{{ t("settings.sourceHint") }}</div>
      </n-card>

      <n-collapse :default-expanded-names="['guard', 'logs']" arrow-placement="right">
        <!-- 守卫策略 -->
        <n-collapse-item :title="t('settings.guardTitle')" name="guard">
          <template #header-extra><n-tag size="tiny" :bordered="false" type="success">{{ t("settings.hotNow") }}</n-tag></template>
          <n-form label-placement="left" label-width="170" :show-feedback="false" style="max-width: 660px;">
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
        </n-collapse-item>

        <!-- 日志 -->
        <n-collapse-item :title="t('settings.logsTitle')" name="logs">
          <template #header-extra><n-tag size="tiny" :bordered="false">{{ t("settings.hotLater") }}</n-tag></template>
          <n-form label-placement="left" label-width="170" :show-feedback="false" style="max-width: 660px;">
            <n-form-item :label="t('settings.retention')">
              <n-input-number v-model:value="form.logRetentionDays" :min="1" :max="3650" style="width: 200px;" />
            </n-form-item>
            <n-form-item :label="t('settings.runtimeMax')">
              <n-input-number v-model:value="form.runtimeLogMax" :min="100" :max="1000000" style="width: 200px;" />
            </n-form-item>
          </n-form>
          <div class="dim" style="font-size: 12.5px; margin-bottom: 10px;">{{ t("settings.logsHint") }}</div>
          <n-button size="small" :loading="isBusy('prune')" @click="pruneNow">{{ t("settings.pruneNow") }}</n-button>
        </n-collapse-item>

        <!-- 管理员密钥 -->
        <n-collapse-item :title="t('settings.adminKeyTitle')" name="key">
          <template #header-extra><n-tag size="tiny" :bordered="false">{{ t("settings.hotReadonly") }}</n-tag></template>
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
          <div class="row" style="margin-top: 12px;">
            <n-button size="small" type="warning" :loading="isBusy('resetKey')" @click="resetAdminKey">
              {{ t("settings.resetKey") }}
            </n-button>
            <span class="dim" style="font-size: 12px;">{{ t("settings.resetKeyHint") }}</span>
          </div>
        </n-collapse-item>

        <!-- 模型目录 -->
        <n-collapse-item :title="t('settings.modelsTitle')" name="models">
          <template #header-extra><n-tag size="tiny" :bordered="false">{{ t("settings.hotReadonly") }}</n-tag></template>
          <n-grid cols="1 700:2" responsive="screen" :x-gap="16" :y-gap="10" item-responsive>
            <n-gi>
              <div class="faint" style="font-size: 11.5px;">{{ t("settings.modelsSource") }}</div>
              <n-tag size="small" :bordered="false">{{ models?.source ?? "—" }}</n-tag>
            </n-gi>
            <n-gi>
              <div class="faint" style="font-size: 11.5px;">{{ t("settings.modelCount") }}</div>
              <div class="num" style="font-size: 15px;">{{ models?.count ?? 0 }}</div>
            </n-gi>
          </n-grid>
          <n-alert v-if="models?.error" type="warning" :bordered="false" style="margin-top: 10px; font-size: 12px;">
            {{ models.error }}
          </n-alert>
          <n-button size="small" style="margin-top: 12px;" :loading="isBusy('models')" @click="refreshModels">
            {{ t("settings.refreshModels") }}
          </n-button>
        </n-collapse-item>
      </n-collapse>

      <!-- 改了什么就保存什么；没改动时这条不出现 -->
      <div v-if="dirtyKeys.length" class="action-bar">
        <n-tag size="small" type="warning" :bordered="false">{{ t("settings.dirty", { n: dirtyKeys.length }) }}</n-tag>
        <span class="dim" style="font-size: 12px;">{{ t("settings.saveHint") }}</span>
        <div class="spacer" />
        <n-button size="small" quaternary @click="revert">{{ t("settings.revert") }}</n-button>
        <n-button size="small" type="primary" :loading="isBusy('save')" @click="save">{{ t("common.save") }}</n-button>
      </div>
    </template>

    <secret-modal
      v-model:show="newKey.show"
      :title="t('settings.newKeyTitle')"
      :hint="t('settings.newKeyHint')"
      :value="newKey.value"
    />
  </div>
</template>
