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
import { fmtTime } from "@/utils/format";
import { useAction, useAsync } from "@/composables/useAsync";
import { useUpdateCheck } from "@/composables/useUpdateCheck";
import { backendVersion } from "@/api/session";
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
const { info: updateInfo, checking: updateChecking, hasUpdate, checkForUpdate } = useUpdateCheck();
const dialog = dialogBox.api;

/* 「关于」里的更新信息：时间一律格式化，不把 GitHub 的 ISO 原文丢给人看 */
const notesModal = ref<InstanceType<typeof UpdateNotesModal> | null>(null);

function fmtIso(iso: string | null | undefined): string {
  if (!iso) return "—";
  const ts = Date.parse(iso);
  return Number.isFinite(ts) ? fmtTime(ts) : iso;
}

const lastChecked = computed(() => {
  const at = updateInfo.value?.checkedAt;
  return at ? fmtTime(at) : t("update.neverChecked");
});

const sourceText = computed(() => {
  const info = updateInfo.value;
  if (!info) return "—";
  return info.via === "browser" ? t("update.viaBrowser") : t("update.viaServer");
});

/* 后端版本号异步到手后再校一次，避免拿旧版本号跟 latest 比 */
watch(
  () => backendVersion.value,
  (v) => {
    if (v) void checkForUpdate(v);
  }
);

const EMPTY: Settings = {
  guardMode: "strict", stegoMode: "block", reqIdInResponse: "error",
  injectMissing: false, deviceIdMode: "per-account", sharedDeviceId: null,
  poolStrategy: "sticky", poolStickySec: 1800,
  logRetentionDays: 14, runtimeLogMax: 20000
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

/* ---------- 出口检测 ---------- */
interface Probe {
  ok: boolean;
  ip: string | null;
  /** Cloudflare 判定的地区 / 边缘机房 / TLS —— 这就是 Anthropic 实际看到的 */
  loc: string | null;
  colo: string | null;
  tls: string | null;
  warp: string | null;
  error: string | null;
  ms: number;
}
interface Egress {
  proxyConfigured: boolean;
  proxy: string | null;
  proxyIgnored: boolean;
  conclusive: boolean;
  /** ok / warn / fatal / unknown */
  verdict: string;
  /** 逐条风险 */
  issues: string[];
  summary: string;
  url: string;
  direct: Probe;
  proxied: Probe;
}
const egress = ref<Egress | null>(null);

/** 出口判定 → 徽标样式与文案（跟「检查更新」那套一致：一眼看出好坏） */
const egressVerdict = computed(() => {
  const v = egress.value?.verdict ?? "unknown";
  if (v === "ok") return { type: "success" as const, text: t("settings.egressOk") };
  if (v === "warn") return { type: "warning" as const, text: t("settings.egressWarn") };
  if (v === "fatal") return { type: "error" as const, text: t("settings.egressFatal") };
  return { type: "default" as const, text: t("settings.egressUnknown") };
});

/** Anthropic 侧看到的出口，一行说清：IP · 地区 · 机房 · TLS */
const egressWhere = computed(() => {
  const p = egress.value?.proxied;
  if (!p?.ip) return t("settings.egressNoData");
  return [p.ip, p.loc, p.colo, p.tls].filter(Boolean).join(" · ");
});


async function runEgress(): Promise<void> {
  const r = await exec("egress", () => post<Egress>("/net/ipcheck"));
  if (r.ok && r.value) egress.value = r.value;
}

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
  if (r.ok) await loadHidden();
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

onMounted(() => {
  void load();
  void loadLimits();
  void loadHidden();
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

        <!-- 日志 -->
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

        <!-- 管理员密钥 -->
        <n-collapse-item :title="t('settings.adminKeyTitle')" name="key">
          <template #header-extra>
            <n-tag size="tiny" :bordered="false">{{ t("settings.hotReadonly") }}</n-tag>
          </template>
          <n-space vertical :size="12">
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
            <div class="row">
              <n-button size="small" type="warning" :loading="isBusy('resetKey')" @click="resetAdminKey">
                {{ t("settings.resetKey") }}
              </n-button>
              <span class="dim" style="font-size: 12px">{{ t("settings.resetKeyHint") }}</span>
            </div>
          </n-space>
        </n-collapse-item>

        <!-- 模型目录 -->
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
        <!-- 出口检测 -->
        <n-collapse-item :title="t('settings.egressTitle')" name="egress">
          <template #header-extra>
            <n-tag size="tiny" :bordered="false">{{ t("settings.hotReadonly") }}</n-tag>
          </template>
          <n-space vertical :size="12">
            <div class="row">
              <n-button size="small" :loading="isBusy('egress')" @click="runEgress">{{ t("settings.egressRun") }}</n-button>
              <span class="dim" style="font-size: 12px">{{ t("settings.egressHint") }}</span>
            </div>
            <!-- 照「检查更新」的样子：状态徽标打头，一行说清上游看到的出口，风险逐条列 -->
            <template v-if="egress">
              <div class="egress-head">
                <n-tag size="small" :bordered="false" :type="egressVerdict.type">{{ egressVerdict.text }}</n-tag>
                <span class="mono egress-where">{{ egressWhere }}</span>
                <div class="spacer" />
                <n-button size="tiny" quaternary :loading="isBusy('egress')" @click="runEgress">
                  {{ t("settings.egressRun") }}
                </n-button>
              </div>
              <div class="egress-meta">
                <span class="dim">{{ t("settings.egressVia") }}</span>
                <span class="mono">{{ egress.proxy ?? t("settings.egressNone") }}</span>
                <span class="dim">·</span>
                <span class="dim">{{ t("settings.egressDirect") }}</span>
                <span class="mono">{{ egress.direct?.ip ?? t("settings.egressNoData") }}</span>
              </div>
              <n-alert v-if="egress.issues && egress.issues.length" type="warning" :bordered="false">
                <div v-for="(it, i) in egress.issues" :key="i">{{ it }}</div>
              </n-alert>
              <div class="dim" style="font-size: 12px">{{ egress.summary }}</div>
            </template>
            <n-skeleton v-else-if="isBusy('egress')" text :repeat="3" />
          </n-space>
        </n-collapse-item>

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

        <!-- 关于 / 更新检查 -->
        <n-collapse-item :title="t('settings.aboutTitle')" name="about">
          <template #header-extra>
            <n-space align="center" :size="8">
              <n-tag v-if="hasUpdate" size="tiny" type="warning" :bordered="false">
                {{ t("update.available") }}
              </n-tag>
              <n-button size="tiny" :loading="updateChecking" @click="checkForUpdate(backendVersion, true)">
                {{ t("update.check") }}
              </n-button>
            </n-space>
          </template>
          <n-space vertical :size="12">
            <!-- 信息块：两列自适应，窄屏自动变一列；时间全部格式化过 -->
            <div class="about-grid">
              <div class="about-item">
                <div class="field-label">{{ t("update.current") }}</div>
                <div class="mono about-value">v{{ backendVersion || "—" }}</div>
              </div>
              <div class="about-item">
                <div class="field-label">{{ t("update.latest") }}</div>
                <div class="mono about-value">
                  {{ updateInfo?.latest ? "v" + updateInfo.latest : t("update.never") }}
                </div>
              </div>
              <div class="about-item">
                <div class="field-label">{{ t("update.status") }}</div>
                <div class="about-value">
                  <n-tag v-if="hasUpdate" size="tiny" type="warning" :bordered="false">
                    {{ t("update.statusNew", { v: updateInfo?.latest ? "v" + updateInfo.latest : "" }) }}
                  </n-tag>
                  <n-tag v-else-if="updateInfo" size="tiny" type="success" :bordered="false">
                    {{ t("update.upToDate") }}
                  </n-tag>
                  <span v-else class="dim">{{ t("update.neverChecked") }}</span>
                </div>
              </div>
              <div class="about-item">
                <div class="field-label">{{ t("update.publishedAt") }}</div>
                <div class="mono about-value dim">{{ fmtIso(updateInfo?.publishedAt) }}</div>
              </div>
              <div class="about-item">
                <div class="field-label">{{ t("update.checkedAt") }}</div>
                <div class="mono about-value dim">{{ lastChecked }}</div>
              </div>
              <div class="about-item">
                <div class="field-label">{{ t("update.source") }}</div>
                <div class="about-value dim">{{ sourceText }}</div>
              </div>
            </div>

            <n-alert v-if="updateInfo?.error" type="warning" :bordered="false">
              {{ updateInfo.error }}
            </n-alert>

            <n-space align="center" :size="8">
              <n-button size="small" type="primary" @click="notesModal?.open()">
                {{ t("update.notesBtn") }}
              </n-button>
              <n-button
                v-if="updateInfo?.url"
                size="small"
                quaternary
                tag="a"
                :href="updateInfo.url"
                target="_blank"
                rel="noreferrer"
              >
                {{ t("update.openGithub") }}
              </n-button>
            </n-space>

            <UpdateNotesModal ref="notesModal" :version="backendVersion" />
          </n-space>
        </n-collapse-item>
      </n-collapse>

      <!-- 有改动才浮出来 -->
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

    <secret-modal
      v-model:show="newKey.show"
      :title="t('settings.newKeyTitle')"
      :hint="t('settings.newKeyHint')"
      :value="newKey.value"
    />
  </div>
</template>

<style scoped>
/* 出口状态：徽标 + 一行出口信息，排布与「检查更新」一致 */
.egress-head {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.egress-where {
  font-size: 12.5px;
  word-break: break-all;
}
.egress-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  flex-wrap: wrap;
}
/* 「关于」信息块：两列自适应，窄屏自动变一列 */
.about-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 10px 18px;
}
.about-item {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.about-value {
  font-size: 13px;
}
</style>
