<script setup lang="ts">
import { computed, h, onMounted } from "vue";
import { useI18n } from "vue-i18n";
import {
  NAlert, NButton, NCard, NDescriptions, NDescriptionsItem, NGi, NGrid, NIcon,
  NProgress, NSkeleton, NStatistic, NTag, NTooltip
} from "naive-ui";
import { RefreshOutline } from "@vicons/ionicons5";

import { useOverview } from "@/composables/useOverview";
import ChartArea from "@/components/ChartArea.vue";
import { NDataTable } from "naive-ui";
import type { DataTableColumns } from "naive-ui";
import { useIsMobile } from "@/composables/useMedia";
import { useNow } from "@/composables/useNow";
import { countdown, fmtTime, timeAgo } from "@/utils/format";

/**
 * 概览。
 *
 * 一屏回答四个问题：还有号能跑吗、跑了多少、哪里卡住了、配置长什么样。
 * 「哪里卡住了」是最容易变成空白的一栏 —— 冷却中和额度用尽的号会单独列出来
 * **带倒计时**，不然用户只能看到一个数字然后自己去号池页翻。
 */
const { t } = useI18n();
const now = useNow();
const isMobile = useIsMobile();
const { data, loading, error, refresh } = useOverview();

onMounted(() => void refresh());

const pool = computed(() => data.value?.pool ?? null);
const metrics = computed(() => data.value?.metrics ?? null);
const traceRows = computed(() => metrics.value?.traces ?? []);
const traceColumns = computed<DataTableColumns<{ at: number; key: string; account: string; model: string; status: number; tokensIn: number; tokensOut: number; ms: number; chain: string[] }>>(() => [
  { title: t("overview.trTime"), key: "at", width: 90, render: (r) => fmtTime(r.at) },
  { title: t("overview.trKey"), key: "key", width: 110, ellipsis: { tooltip: true } },
  { title: t("overview.trAccount"), key: "account", width: 130, ellipsis: { tooltip: true } },
  { title: t("overview.trModel"), key: "model", width: 150, ellipsis: { tooltip: true } },
  { title: t("overview.trStatus"), key: "status", width: 70,
    render: (r) => h(NTag, { size: "tiny", bordered: false, type: r.status < 400 ? "success" : "error" }, { default: () => String(r.status) }) },
  { title: "Token", key: "tokens", width: 110,
    render: (r) => (r.tokensIn + r.tokensOut).toLocaleString() },
  { title: t("overview.trMs"), key: "ms", width: 80,
    render: (r) => (r.ms ? r.ms + "ms" : "—") },
  { title: t("overview.trChain"), key: "chain",
    render: (r) => r.chain.length ? r.chain.join(" → ") : "—" }
]);
const refreshInfo = computed(() => data.value?.tokenRefresh ?? null);

const health = computed(() => {
  const p = pool.value;
  if (!p) return null;
  if (p.total === 0) return { type: "warning" as const, text: t("overview.hintEmpty") };
  if (p.active === 0) return { type: "error" as const, text: t("overview.hintDead") };
  if (p.errored + p.exhausted > 0) return { type: "warning" as const, text: t("overview.hintPartial") };
  return { type: "success" as const, text: t("overview.hintOk") };
});

/** 策略枚举上屏前翻成人话，别直接露 strict / block / error */
function guardText(v: string): string {
  return t("settings.guard" + v.charAt(0).toUpperCase() + v.slice(1));
}
function stegoText(v: string): string {
  return t("settings.stego" + v.charAt(0).toUpperCase() + v.slice(1));
}
function reqIdText(v: string): string {
  return t("settings.reqId" + v.charAt(0).toUpperCase() + v.slice(1));
}

/** 号池构成：每条一个百分比条，颜色和状态标签保持一致 */
const poolRows = computed(() => {
  const p = pool.value;
  if (!p || p.total === 0) return [];
  const rows = [
    { key: "active", label: t("accounts.statusActive"), n: p.active, color: "#34d399" },
    { key: "cooling", label: t("accounts.statusCooling"), n: p.cooling, color: "#fbbf24" },
    { key: "exhausted", label: t("accounts.statusExhausted"), n: p.exhausted, color: "#f97316" },
    { key: "errored", label: t("accounts.statusError"), n: p.errored, color: "#f87171" },
    { key: "disabled", label: t("accounts.statusDisabled"), n: p.disabled, color: "#5d6779" }
  ];
  return rows
    .filter((r) => r.n > 0)
    .map((r) => ({ ...r, pct: Math.round((r.n / p.total) * 100) }));
});

/** 被卡住的号：冷却中 + 额度用尽，带倒计时 */
const stuck = computed(() => {
  const p = pool.value;
  if (!p) return [];
  const out: Array<{ key: string; label: string; until: number; why: string; type: "warning" | "error" }> = [];
  for (const a of p.coolingList ?? []) {
    out.push({ key: "c" + a.id, label: a.label, until: a.until, why: t("accounts.statusCooling"), type: "warning" });
  }
  for (const a of p.exhaustedList ?? []) {
    out.push({ key: "e" + a.id, label: a.label, until: a.until, why: a.reason || t("accounts.statusExhausted"), type: "error" });
  }
  return out.sort((x, y) => x.until - y.until);
});
</script>

<template>
  <div class="page">
    <n-space justify="end">
      <n-button size="small" quaternary :loading="loading" @click="refresh(true)">
        <template #icon><n-icon :component="RefreshOutline" /></template>
        {{ t("common.refresh") }}
      </n-button>
    </n-space>

    <n-alert v-if="error" type="error" :bordered="false">{{ error }}</n-alert>

    <div v-if="loading && !data" class="grid">
      <n-skeleton v-for="i in 4" :key="i" height="104px" :sharp="false" />
    </div>

    <template v-else-if="data">
      <n-alert v-if="health" :type="health.type" :bordered="false">{{ health.text }}</n-alert>

      <!-- 四个关键数，每个下面挂一行能继续读的细节 -->
      <n-grid cols="1 480:2 900:4" responsive="screen" :x-gap="14" :y-gap="14" item-responsive>
        <n-gi>
          <n-card size="small" hoverable>
            <n-statistic :label="t('overview.poolTotal')" :value="data.pool.total">
              <template #suffix>
                <span class="dim" style="font-size: 12px;">/ {{ data.pool.active }} {{ t("overview.poolActive") }}</span>
              </template>
            </n-statistic>
            <div class="row" style="margin-top: 10px; gap: 6px;">
              <n-tag size="tiny" :bordered="false">{{ t("accounts.kindOauth") }} {{ data.pool.oauth }}</n-tag>
              <n-tag size="tiny" :bordered="false">{{ t("accounts.kindKey") }} {{ data.pool.apikey }}</n-tag>
              <n-tag v-if="data.pool.sticky" size="tiny" :bordered="false" type="info">
                {{ t("overview.sticky") }} {{ data.pool.sticky }}
              </n-tag>
            </div>
          </n-card>
        </n-gi>

        <n-gi>
          <n-card size="small" hoverable>
            <n-statistic :label="t('overview.statRequests')" :value="data.stats.totalRequests" />
            <div class="row" style="margin-top: 10px; gap: 6px;">
              <n-tag size="tiny" :bordered="false" :type="data.stats.blocked ? 'warning' : 'default'">
                {{ t("overview.blocked") }} {{ data.stats.blocked }}
              </n-tag>
              <n-tag size="tiny" :bordered="false" :type="data.stats.errors ? 'error' : 'default'">
                {{ t("overview.errors") }} {{ data.stats.errors }}
              </n-tag>
            </div>
          </n-card>
        </n-gi>

        <n-gi>
          <n-card size="small" hoverable>
            <n-statistic :label="t('overview.stat24h')" :value="data.stats.last24h" />
            <div class="row" style="margin-top: 10px;">
              <n-tag size="tiny" :bordered="false">{{ t("overview.runtimeEntries") }} {{ data.stats.runtimeEntries }}</n-tag>
            </div>
          </n-card>
        </n-gi>

        <n-gi>
          <n-card size="small" hoverable>
            <n-statistic :label="t('overview.todayTokens')" :value="data.today.tokens" />
            <div class="row" style="margin-top: 10px;">
              <n-tag size="tiny" :bordered="false">{{ t("overview.todayRequests") }} {{ data.today.requests }}</n-tag>
            </div>
          </n-card>
        </n-gi>
      </n-grid>

      <n-grid cols="1 900:2" responsive="screen" :x-gap="14" :y-gap="14" item-responsive>
        <!-- 号池构成 -->
        <n-gi>
          <n-card size="small" :title="t('overview.poolTitle')">
            <div v-if="poolRows.length" class="stack" style="gap: 10px;">
              <div v-for="r in poolRows" :key="r.key">
                <div class="row" style="justify-content: space-between; font-size: 12.5px;">
                  <span>{{ r.label }}</span>
                  <span class="num dim">{{ r.n }} · {{ r.pct }}%</span>
                </div>
                <n-progress
                  type="line"
                  :percentage="r.pct"
                  :color="r.color"
                  :height="6"
                  :border-radius="3"
                  :show-indicator="false"
                />
              </div>
            </div>
            <div v-else class="dim" style="font-size: 12.5px;">{{ t("overview.hintEmpty") }}</div>
          </n-card>
        </n-gi>

        <!-- 卡住的号：带倒计时，能直接看出还要等多久 -->
        <n-gi>
          <n-card size="small" :title="t('overview.stuckTitle')">
            <div v-if="stuck.length" class="stack" style="gap: 8px;">
              <div v-for="s in stuck" :key="s.key" class="row" style="justify-content: space-between; gap: 8px;">
                <div class="cell-line" style="min-width: 0;">
                  <n-tag size="tiny" :bordered="false" :type="s.type">{{ s.why }}</n-tag>
                  <span style="font-size: 12.5px;">{{ s.label }}</span>
                </div>
                <n-tooltip>
                  <template #trigger>
                    <span class="num dim">{{ countdown(s.until * 1000, now) }}</span>
                  </template>
                  {{ fmtTime(s.until * 1000, true) }}
                </n-tooltip>
              </div>
            </div>
            <div v-else class="dim" style="font-size: 12.5px;">{{ t("overview.stuckNone") }}</div>
          </n-card>
        </n-gi>
      </n-grid>

      <!-- 上游与策略 -->
      <n-card size="small" :title="t('overview.policy')">
        <n-descriptions :column="isMobile ? 1 : 2" size="small" label-placement="left" bordered>
          <n-descriptions-item :label="t('overview.publicUrl')">
            <span class="mono">{{ data.publicUrl || t("overview.notSet") }}</span>
          </n-descriptions-item>
          <n-descriptions-item :label="t('overview.upstream')">
            <span class="mono">{{ data.upstreamBase }}</span>
          </n-descriptions-item>
          <n-descriptions-item :label="t('overview.guard')">
            <div class="row" style="gap: 6px;">
              <n-tag size="small" :bordered="false" type="info">{{ guardText(data.guardMode) }}</n-tag>
              <n-tag size="small" :bordered="false">{{ t("overview.stego") }} {{ stegoText(data.stegoMode) }}</n-tag>
              <n-tag size="small" :bordered="false" :type="data.injectMissing ? 'warning' : 'default'">
                {{ t("overview.injectMissing") }} {{ data.injectMissing ? t("common.enabled") : t("common.disabled") }}
              </n-tag>
            </div>
          </n-descriptions-item>
          <n-descriptions-item :label="t('overview.deviceIdMode')">
            <n-tooltip>
              <template #trigger>
                <n-tag size="small" :bordered="false" :type="data.deviceIdMode === 'shared' ? 'warning' : 'default'">
                  {{ data.deviceIdMode === "shared" ? t("overview.deviceShared") : t("overview.devicePerAccount") }}
                </n-tag>
              </template>
              {{ data.deviceIdMode === "shared" ? t("overview.deviceSharedHint") : t("overview.devicePerAccountHint") }}
            </n-tooltip>
          </n-descriptions-item>
          <n-descriptions-item :label="t('overview.reqId')">
            <n-tag size="small" :bordered="false">{{ reqIdText(data.reqIdInResponse) }}</n-tag>
          </n-descriptions-item>
        </n-descriptions>
      </n-card>

      <!-- 令牌刷新 -->
      <n-card v-if="refreshInfo" size="small" :title="t('overview.tokenRefresh')">
        <template #header-extra>
          <div class="row" style="gap: 6px;">
            <n-tag size="small" :bordered="false" :type="refreshInfo.enabled ? 'success' : 'default'">
              {{ refreshInfo.enabled ? t("overview.refreshEnabled") : t("overview.refreshDisabled") }}
            </n-tag>
            <n-tag v-if="refreshInfo.busy" size="small" :bordered="false" type="info">{{ t("overview.refreshing") }}</n-tag>
          </div>
        </template>

        <n-grid cols="1 640:2 1100:4" responsive="screen" :x-gap="16" :y-gap="12" item-responsive>
          <n-gi>
            <div class="faint" style="font-size: 11.5px;">{{ t("overview.lastRun") }}</div>
            <n-tooltip>
              <template #trigger>
                <div style="font-size: 13px;">{{ timeAgo(t, refreshInfo.lastRunAt, now) }}</div>
              </template>
              {{ refreshInfo.lastRunAt ? fmtTime(refreshInfo.lastRunAt, true) : t("overview.never") }}
            </n-tooltip>
          </n-gi>
          <n-gi>
            <div class="faint" style="font-size: 11.5px;">{{ t("overview.thisRound") }}</div>
            <div class="row" style="gap: 6px;">
              <n-tag size="tiny" :bordered="false" type="success">+{{ refreshInfo.lastRefreshed }}</n-tag>
              <n-tag size="tiny" :bordered="false" :type="refreshInfo.lastFailed ? 'error' : 'default'">
                -{{ refreshInfo.lastFailed }}
              </n-tag>
              <span class="dim" style="font-size: 11.5px;">/ {{ refreshInfo.lastScanned }}</span>
            </div>
          </n-gi>
          <n-gi>
            <div class="faint" style="font-size: 11.5px;">{{ t("overview.totalRefreshed") }}</div>
            <div class="row" style="gap: 6px;">
              <span class="num">+{{ refreshInfo.totalRefreshed }}</span>
              <span class="num dim">-{{ refreshInfo.totalFailed }}</span>
            </div>
          </n-gi>
          <n-gi>
            <div class="faint" style="font-size: 11.5px;">{{ t("overview.reqPathTitle") }}</div>
            <div class="num">{{ refreshInfo.requestPathRefreshes }}</div>
          </n-gi>
        </n-grid>

        <div class="row" style="margin-top: 12px; gap: 8px;">
          <span class="dim" style="font-size: 12px;">
            {{ t("overview.interval") }} {{ refreshInfo.intervalSec }}s · {{ t("overview.lead") }} {{ refreshInfo.leadSec }}s
          </span>
          <span v-if="refreshInfo.nextRunAt" class="faint" style="font-size: 11.5px;">
            · {{ t("overview.nextRun") }} {{ countdown(refreshInfo.nextRunAt, now) }}
          </span>
        </div>

        <n-alert v-if="refreshInfo.lastError" type="error" :bordered="false" style="margin-top: 10px; font-size: 12px;">
          {{ refreshInfo.lastError }}
        </n-alert>
      </n-card>

  <!-- 吞吐曲线：RPM/TPM 一小时走势（内存桶，重启归零） -->
  <n-card size="small" :title="t('overview.throughput')">
    <template #header-extra>
      <n-space :size="12">
        <n-tag size="tiny" :bordered="false" type="info">RPM {{ metrics?.rpm ?? 0 }}</n-tag>
        <n-tag size="tiny" :bordered="false" type="success">TPM {{ metrics?.tpm ?? 0 }}</n-tag>
      </n-space>
    </template>
    <template v-if="metrics && metrics.minute.length > 1">
      <chart-area :data="metrics.minute.map(b => b.requests)" :height="90" color="#4c8dff" />
      <div class="dim" style="font-size: 11.5px; margin-top: 4px">{{ t("overview.rpmHint") }}</div>
      <chart-area :data="metrics.minute.map(b => b.tokensIn + b.tokensOut)" :height="90" color="#18a058" />
      <div class="dim" style="font-size: 11.5px; margin-top: 4px">{{ t("overview.tpmHint") }}</div>
    </template>
    <n-skeleton v-else text :repeat="2" />
  </n-card>

  <!-- 最近请求链路：每个请求走了哪个 key、进哪个账号、什么结果 -->
  <n-card size="small" :title="t('overview.traces')">
    <n-data-table
      size="small"
      :columns="traceColumns"
      :data="traceRows"
      :max-height="280"
    />
  </n-card>
    </template>
  </div>
</template>
