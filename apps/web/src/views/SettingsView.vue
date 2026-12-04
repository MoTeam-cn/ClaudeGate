<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import {
  NAlert, NButton, NCard, NCollapse, NCollapseItem, NIcon, NInputNumber, NSelect,
  NSkeleton, NSwitch, NTag
} from "naive-ui";
import { FolderOutline, RefreshOutline } from "@vicons/ionicons5";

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
 * 两条设计约束，都是被上一版的实际观感逼出来的：
 *
 * 1. **字段用「小标签在上 + 固定宽度控件」横排**，不用左对齐标签拉满整行 ——
 *    后者在宽屏上会把下拉框拉成一条横贯屏幕的横幅，读起来很难受。
 * 2. **主体自己有内高、内部滚动**，不把整个文档撑高。
 *    保存条因此可以常驻在顶部工具条里，不需要粘在页面底部。
 *
 * 改动是攒批的：只有改动过的键会被提交，可以整批还原。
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
  /* 缺字段退回默认值，别把 undefined 塞进表单 */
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

/* ---------- 模型目录 / 日志清理 ---------- */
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

/** 面板挂载路径，直接读当前地址（hash 前面那段） */
const panelPath = computed(() => {
  const p = window.location.pathname;
  return p.endsWith("/") ? p : p + "/";
});

onMounted(() => void load());
</script>

<template>
  <div class="page">
    <!-- 工具条常驻：保存不需要滚到页面底部 -->
    <div class="toolbar">
      <n-tag v-if="dirtyKeys.length" size="small" type="warning" :bordered="false">
        {{ t("settings.dirty", { n: dirtyKeys.length }) }}
      </n-tag>
      <span v-else class="label">{{ t("settings.synced") }}</span>
      <span class="dim" style="font-size: 12px;">{{ t("settings.sourceHint") }}</span>
      <div class="spacer" />
      <n-button size="small" :loading="loading" @click="load">
        <template #icon><n-icon :component="RefreshOutline" /></template>
        {{ t("common.refresh") }}
      </n-button>
      <n-button size="small" quaternary :disabled="!dirtyKeys.length" @click="revert">
        {{ t("settings.revert") }}
      </n-button>
      <n-button size="small" type="primary" :disabled="!dirtyKeys.length" :loading="isBusy('save')" @click="save">
        {{ t("common.save") }}
      </n-button>
    </div>

    <n-alert v-if="error" type="error" :bordered="false">{{ error }}</n-alert>

    <n-card v-if="loading && !loaded" size="small"><n-skeleton height="300px" /></n-card>

    <!-- 主体固定内高、内部滚动：页面本身不再被这十几项拉长 -->
    <n-card v-else-if="loaded" size="small" content-style="padding: 2px 10px;">
      <div class="settings-shell cg-scroll">
        <n-collapse :default-expanded-names="['guard', 'logs']" arrow-placement="right">
          <!-- 守卫与隐写 -->
          <n-collapse-item :title="t('settings.guardTitle')" name="guard">
            <template #header-extra>
              <n-tag size="tiny" :bordered="false" type="success">{{ t("settings.hotNow") }}</n-tag>
            </template>
            <div class="field-grid">
              <div class="field field-w-md">
                <div class="field-label">{{ t("settings.guardMode") }}</div>
                <n-select v-model:value="form.guardMode" size="small" :options="guardOptions" />
              </div>
              <div class="field field-w-md">
                <div class="field-label">{{ t("settings.stegoMode") }}</div>
                <n-select v-model:value="form.stegoMode" size="small" :options="stegoOptions" />
              </div>
              <div class="field field-w-md">
                <div class="field-label">{{ t("settings.reqId") }}</div>
                <n-select v-model:value="form.reqIdInResponse" size="small" :options="reqIdOptions" />
              </div>
              <div class="field field-w-sm">
                <div class="field-label">{{ t("settings.injectMissing") }}</div>
                <div style="height: 28px; display: flex; align-items: center;">
                  <n-switch v-model:value="form.injectMissing" size="small" />
                </div>
              </div>
            </div>
          </n-collapse-item>

          <!-- 日志 -->
          <n-collapse-item :title="t('settings.logsTitle')" name="logs">
            <template #header-extra>
              <n-tag size="tiny" :bordered="false">{{ t("settings.hotLater") }}</n-tag>
            </template>
            <div class="field-grid">
              <div class="field field-w-sm">
                <div class="field-label">{{ t("settings.retention") }}</div>
                <n-input-number v-model:value="form.logRetentionDays" size="small" :min="1" :max="3650" style="width: 100%;" />
              </div>
              <div class="field field-w-sm">
                <div class="field-label">{{ t("settings.runtimeMax") }}</div>
                <n-input-number v-model:value="form.runtimeLogMax" size="small" :min="100" :max="1000000" style="width: 100%;" />
              </div>
              <div class="field">
                <div class="field-label">&nbsp;</div>
                <n-button size="small" :loading="isBusy('prune')" @click="pruneNow">{{ t("settings.pruneNow") }}</n-button>
              </div>
            </div>
            <div class="field-hint" style="margin-top: 10px;">{{ t("settings.logsHint") }}</div>
          </n-collapse-item>

          <!-- 管理员密钥 -->
          <n-collapse-item :title="t('settings.adminKeyTitle')" name="key">
            <template #header-extra>
              <n-tag size="tiny" :bordered="false">{{ t("settings.hotReadonly") }}</n-tag>
            </template>
            <div v-if="keyInfo" class="kv">
              <div class="kv-row">
                <span class="kv-key">{{ t("settings.keyFile") }}</span>
                <span class="kv-val mono">{{ keyInfo.keyFile }}</span>
              </div>
              <div class="kv-row">
                <span class="kv-key">{{ t("settings.fingerprint") }}</span>
                <span class="kv-val mono dim">{{ keyInfo.masterFingerprint || "—" }}</span>
              </div>
              <div class="kv-row">
                <span class="kv-key">{{ t("settings.envMirrored") }}</span>
                <span class="kv-val">
                  <n-tag size="small" :bordered="false" :type="keyInfo.envMirrored ? 'success' : 'default'">
                    {{ keyInfo.envMirrored ? t("common.enabled") : t("common.disabled") }}
                  </n-tag>
                </span>
              </div>
            </div>
            <div class="row" style="margin-top: 14px; gap: 10px;">
              <n-button size="small" type="warning" :loading="isBusy('resetKey')" @click="resetAdminKey">
                {{ t("settings.resetKey") }}
              </n-button>
              <span class="field-hint">{{ t("settings.resetKeyHint") }}</span>
            </div>
          </n-collapse-item>

          <!-- 模型目录 -->
          <n-collapse-item :title="t('settings.modelsTitle')" name="models">
            <template #header-extra>
              <n-tag size="tiny" :bordered="false">{{ t("settings.hotReadonly") }}</n-tag>
            </template>
            <div class="field-grid">
              <div class="field field-w-sm">
                <div class="field-label">{{ t("settings.modelsSource") }}</div>
                <n-tag size="small" :bordered="false" style="align-self: flex-start;">{{ models?.source ?? "—" }}</n-tag>
              </div>
              <div class="field field-w-sm">
                <div class="field-label">{{ t("settings.modelCount") }}</div>
                <div class="num" style="font-size: 15px; height: 28px; display: flex; align-items: center;">
                  {{ models?.count ?? 0 }}
                </div>
              </div>
              <div class="field">
                <div class="field-label">&nbsp;</div>
                <n-button size="small" :loading="isBusy('models')" @click="refreshModels">
                  {{ t("settings.refreshModels") }}
                </n-button>
              </div>
            </div>
            <n-alert v-if="models?.error" type="warning" :bordered="false" style="margin-top: 12px; font-size: 12px;">
              {{ models.error }}
            </n-alert>
          </n-collapse-item>

          <!-- 关于 -->
          <n-collapse-item :title="t('settings.aboutTitle')" name="about">
            <template #header-extra>
              <n-tag size="tiny" :bordered="false">{{ t("settings.hotReadonly") }}</n-tag>
            </template>
            <div class="kv">
              <div class="kv-row">
                <span class="kv-key">{{ t("settings.version") }}</span>
                <span class="kv-val mono">v{{ backendVersion || "—" }}</span>
              </div>
              <div class="kv-row">
                <span class="kv-key">{{ t("settings.panelPath") }}</span>
                <span class="kv-val mono">{{ panelPath }}</span>
              </div>
              <div class="kv-row">
                <span class="kv-key">{{ t("settings.sourceTitle") }}</span>
                <span class="kv-val field-hint" style="white-space: normal;">{{ t("settings.sourceHint") }}</span>
              </div>
            </div>
          </n-collapse-item>
        </n-collapse>
      </div>
    </n-card>

    <secret-modal
      v-model:show="newKey.show"
      :title="t('settings.newKeyTitle')"
      :hint="t('settings.newKeyHint')"
      :value="newKey.value"
    />
  </div>
</template>
