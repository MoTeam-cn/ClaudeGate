<script setup lang="ts">
import { computed, h, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import {
  NAlert, NButton, NCard, NDataTable, NDescriptions, NDescriptionsItem, NInputNumber,
  NSelect, NSkeleton, NSpace, NSwitch, NTag
} from "naive-ui";
import type { DataTableColumns } from "naive-ui";

import SecretModal from "@/components/SecretModal.vue";
import UpdateNotesModal from "@/components/UpdateNotesModal.vue";
import AdminKeyPanel from "./parts/AdminKeyPanel.vue";
import EgressPanel from "./parts/EgressPanel.vue";
import ModelLimitsPanel from "./parts/ModelLimitsPanel.vue";
import PricingPanel from "./parts/PricingPanel.vue";
import BackupPanel from "./parts/BackupPanel.vue";
import { fmtTime } from "@/utils/format";
import { useAction, useAsync } from "@/composables/useAsync";
import { dialogBox } from "@/ui";
import { get, post } from "@/api/client";

interface Settings {
  guardMode: string;
  stegoMode: string;
  reqIdInResponse: string;
  injectMissing: boolean;
  /** per-account：每号一个 device_id / shared：全池共用一个 */
  deviceIdMode: string;
  /** 已固定的共用指纹；null 表示还没生成过 */
  sharedDeviceId?: string | null;
  /** sticky：一个会话认准一个号 / balanced：按窗口轮流 */
  poolStrategy: string;
  /** balanced 下同一会话最多占一个号多久（秒） */
  poolStickySec: number;
  logRetentionDays: number;
  runtimeLogMax: number;
  /** 认证风控：同 IP 窗口内失败达阈值就封禁 */
  authGuard: boolean;
  authGuardMaxFails: number;
  authGuardWindowSec: number;
  authGuardBlockSec: number;
}

interface KeyInfo { keyFile: string; envFile: string; envMirrored: boolean; masterFingerprint: string }
interface ModelsStatus { source?: string; count?: number; error?: string | null }

/**
 * 设置。
 *
 * 结构照抄 codex-gateway 的 Settings.vue：一张说明卡 + 一组折叠节 + 底部吸附保存条。
 * 每个字段是「小标签在上、控件固定宽度」的水一行横排（.field-label + div width），
 * 不用 n-form 的左标签栏 —— 后者在宽屏上会把控件拉成横幅。
 */
const { t } = useI18n();
const { isBusy, exec } = useAction();
const dialog = dialogBox.api;

/* 「关于」里的更新信息：时间一律格式化，不把 GitHub 的 ISO 原文丢给人看 */



const EMPTY: Settings = {
  guardMode: "strict", stegoMode: "block", reqIdInResponse: "error",
  injectMissing: false, deviceIdMode: "per-account", sharedDeviceId: null,
  poolStrategy: "sticky", poolStickySec: 1800,
  logRetentionDays: 14, runtimeLogMax: 20000,
  authGuard: true, authGuardMaxFails: 10, authGuardWindowSec: 300, authGuardBlockSec: 900
};

const poolOptions = computed(() => [
  { label: t("settings.poolSticky"), value: "sticky" },
  { label: t("settings.poolBalanced"), value: "balanced" }
]);

const form = ref<Settings>({ ...EMPTY });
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

/* 设备指纹：单 IP 小号池更适合共用（一台设备登几个号），多 IP 大号池适合按号分 */
const deviceIdOptions = computed(() => [
  { label: t("settings.devicePerAccount"), value: "per-account" },
  { label: t("settings.deviceShared"), value: "shared" }
]);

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

onMounted(() => {
  void load();
});
</script>

<template>
  <div class="page has-sticky-bar">
    <n-card v-if="loading && !loaded" size="small"><n-skeleton height="220px" /></n-card>

    <template v-else-if="loaded">
      <n-alert v-if="error" type="error" :bordered="false">{{ error }}</n-alert>

      <n-card size="small" :title="t('settings.sourceTitle')">
        <template #header-extra>
          <n-tag size="small" :bordered="false" :type="dirtyKeys.length ? 'warning' : 'success'">
            {{ dirtyKeys.length ? t("settings.dirty", { n: dirtyKeys.length }) : t("settings.synced") }}
          </n-tag>
        </template>
        <div class="dim" style="font-size: 12px">{{ t("settings.sourceHint") }}</div>
      </n-card>

      <n-collapse :default-expanded-names="['guard', 'logs']" arrow-placement="right">
        <!-- 守卫与隐写 -->
        <n-collapse-item :title="t('settings.guardTitle')" name="guard">
          <template #header-extra>
            <n-tag size="tiny" :bordered="false" type="success">{{ t("settings.hotNow") }}</n-tag>
          </template>
          <div class="row" style="gap: 14px; flex-wrap: wrap; align-items: flex-end">
            <div style="width: 200px">
              <div class="field-label">{{ t("settings.guardMode") }}</div>
              <n-select v-model:value="form.guardMode" size="small" :options="guardOptions" style="width: 100%" />
            </div>
            <div style="width: 200px">
              <div class="field-label">{{ t("settings.stegoMode") }}</div>
              <n-select v-model:value="form.stegoMode" size="small" :options="stegoOptions" style="width: 100%" />
            </div>
            <div style="width: 200px">
              <div class="field-label">{{ t("settings.reqId") }}</div>
              <n-select v-model:value="form.reqIdInResponse" size="small" :options="reqIdOptions" style="width: 100%" />
            </div>
            <div style="width: 220px">
              <div class="field-label">{{ t("settings.deviceIdMode") }}</div>
              <n-select v-model:value="form.deviceIdMode" size="small" :options="deviceIdOptions" style="width: 100%" />
            </div>
            <div style="width: 220px">
              <div class="field-label">{{ t("settings.poolStrategy") }}</div>
              <n-select v-model:value="form.poolStrategy" size="small" :options="poolOptions" style="width: 100%" />
            </div>
            <div>
              <div class="field-label">{{ t("settings.injectMissing") }}</div>
              <n-switch v-model:value="form.injectMissing" size="small" />
            </div>
          </div>
          <div class="dim" style="font-size: 12px; margin-top: 8px">
            {{ t("settings.poolHint", { n: Math.round((form.poolStickySec || 1800) / 60) }) }}
            <br />
            {{ t("settings.deviceIdHint") }}
            <template v-if="form.deviceIdMode === 'shared'">
              <br />
              {{ t("settings.sharedNow") }}：
              <span class="mono">{{ form.sharedDeviceId ? form.sharedDeviceId.slice(0, 16) + "…" : t("accounts.devicePending") }}</span>
            </template>
          </div>
        </n-collapse-item>

        <!-- 认证风控 -->
        <n-collapse-item :title="t('settings.authGuardTitle')" name="authGuard">
          <template #header-extra>
            <n-tag size="tiny" :bordered="false" :type="form.authGuard ? 'success' : 'default'">
              {{ form.authGuard ? t("common.enabled") : t("common.disabled") }}
            </n-tag>
          </template>
          <div class="row" style="gap: 14px; flex-wrap: wrap; align-items: flex-end">
            <div>
              <div class="field-label">{{ t("settings.authGuard") }}</div>
              <n-switch v-model:value="form.authGuard" size="small" />
            </div>
            <div style="width: 160px">
              <div class="field-label">{{ t("settings.authGuardMaxFails") }}</div>
              <n-input-number v-model:value="form.authGuardMaxFails" size="small" :min="1" :max="10000" style="width: 100%" />
            </div>
            <div style="width: 160px">
              <div class="field-label">{{ t("settings.authGuardWindowSec") }}</div>
              <n-input-number v-model:value="form.authGuardWindowSec" size="small" :min="1" :max="86400" style="width: 100%" />
            </div>
            <div style="width: 160px">
              <div class="field-label">{{ t("settings.authGuardBlockSec") }}</div>
              <n-input-number v-model:value="form.authGuardBlockSec" size="small" :min="1" :max="604800" style="width: 100%" />
            </div>
          </div>
          <div class="dim" style="font-size: 12px; margin-top: 8px">
            {{ t("settings.authGuardHint", {
              n: form.authGuardMaxFails,
              w: Math.round((form.authGuardWindowSec || 300) / 60),
              b: Math.round((form.authGuardBlockSec || 900) / 60)
            }) }}
          </div>
        </n-collapse-item>

        <!-- 日志 -->
        <n-collapse-item :title="t('settings.backupTitle')" name="backup" data-tour="settings-backup">
          <backup-panel />
        </n-collapse-item>

        <n-collapse-item :title="t('settings.logsTitle')" name="logs">
          <template #header-extra>
            <n-tag size="tiny" :bordered="false">{{ t("settings.hotLater") }}</n-tag>
          </template>
          <n-space vertical :size="12">
            <div class="row" style="gap: 14px; flex-wrap: wrap; align-items: flex-end">
              <div style="width: 150px">
                <div class="field-label">{{ t("settings.retention") }}</div>
                <n-input-number v-model:value="form.logRetentionDays" size="small" :min="1" :max="3650" style="width: 100%" />
              </div>
              <div style="width: 150px">
                <div class="field-label">{{ t("settings.runtimeMax") }}</div>
                <n-input-number v-model:value="form.runtimeLogMax" size="small" :min="100" :max="1000000" style="width: 100%" />
              </div>
              <n-button size="small" :loading="isBusy('prune')" @click="pruneNow">{{ t("settings.pruneNow") }}</n-button>
            </div>
            <n-alert type="info" :bordered="false">{{ t("settings.logsHint") }}</n-alert>
          </n-space>
        </n-collapse-item>

      <admin-key-panel :key-info="keyInfo" @done="load" />
        <!-- 模型目录 -->
        <pricing-panel />

        <n-collapse-item :title="t('settings.modelsTitle')" name="models">
          <template #header-extra>
            <n-tag size="tiny" :bordered="false">{{ t("settings.hotReadonly") }}</n-tag>
          </template>
          <n-space vertical :size="12">
            <div class="row" style="gap: 18px; align-items: flex-end">
              <div>
                <div class="field-label">{{ t("settings.modelsSource") }}</div>
                <n-tag size="small" :bordered="false">{{ models?.source ?? "—" }}</n-tag>
              </div>
              <div>
                <div class="field-label">{{ t("settings.modelCount") }}</div>
                <div class="num" style="font-size: 13px">{{ models?.count ?? 0 }}</div>
              </div>
              <n-button size="small" :loading="isBusy('models')" @click="refreshModels">
                {{ t("settings.refreshModels") }}
              </n-button>
            </div>
            <n-alert v-if="models?.error" type="warning" :bordered="false">{{ models.error }}</n-alert>
          </n-space>
        </n-collapse-item>
      <egress-panel @done="load" />
      <model-limits-panel @done="load" />
        <about-panel />
      <!-- 有改动才浮出来 -->
      </n-collapse>
      <Transition name="slide-up">
        <div v-if="dirtyKeys.length" class="sticky-bar">
          <n-tag size="small" type="warning" :bordered="false">{{ t("settings.dirty", { n: dirtyKeys.length }) }}</n-tag>
          <span class="dim bar-hint" style="font-size: 12px">{{ t("settings.saveHint") }}</span>
          <div class="bar-grow" />
          <n-button size="small" quaternary @click="revert">{{ t("settings.revert") }}</n-button>
          <n-button size="small" type="primary" :loading="isBusy('save')" @click="save">{{ t("common.save") }}</n-button>
        </div>
      </Transition>
    </template>

  </div>
</template>

