<script setup lang="ts">
import { computed, onMounted } from "vue";
import { useI18n } from "vue-i18n";
import {
  NAlert, NButton, NCard, NDescriptions, NDescriptionsItem, NGi, NGrid, NProgress,
  NSkeleton, NSpace, NStatistic, NTag, NTooltip
} from "naive-ui";

import { useOverview } from "../composables/useOverview";
import { useIsMobile } from "../composables/useMedia";
import { useNow } from "../composables/useNow";
import { fmtTime, timeAgo } from "../utils/format";

/**
 * 概览。
 *
 * 一屏回答三个问题：号池还能不能用、今天跑了多少、配置长什么样。
 * 号池那一栏用**堆叠条 + 分类计数**而不是四个并排数字 ——
 * 比例一眼能看出来，比读四个数再心算快。
 */
const { t } = useI18n();
const now = useNow();
const isMobile = useIsMobile();
const { data, loading, refresh } = useOverview();

onMounted(() => void refresh());

const pool = computed(() => data.value?.pool ?? null);

/** 体检结论：空池 / 全挂 / 部分不可用 / 健康 */
const health = computed(() => {
  const p = pool.value;
  if (!p) return null;
  if (p.total === 0) return { type: "warning" as const, text: t("overview.hintEmpty") };
  if (p.active === 0) return { type: "error" as const, text: t("overview.hintDead") };
  if (p.error + p.exhausted > 0) return { type: "warning" as const, text: t("overview.hintPartial") };
  return { type: "success" as const, text: t("overview.hintOk") };
});

/** 号池构成：每条一个百分比条，颜色和状态标签一致 */
const poolRows = computed(() => {
  const p = pool.value;
  if (!p || p.total === 0) return [];
  const rows: Array<{ key: string; label: string; n: number; color: string }> = [
    { key: "active", label: t("accounts.statusActive"), n: p.active, color: "#34d399" },
    { key: "cooling", label: t("accounts.statusCooling"), n: p.cooling, color: "#fbbf24" },
    { key: "exhausted", label: t("accounts.statusExhausted"), n: p.exhausted, color: "#f97316" },
    { key: "error", label: t("accounts.statusError"), n: p.error, color: "#f87171" },
    { key: "disabled", label: t("accounts.statusDisabled"), n: p.disabled, color: "#5d6779" }
  ];
  return rows
    .filter((r) => r.n > 0)
    .map((r) => ({ ...r, pct: Math.round((r.n / p.total) * 100) }));
});

const refreshInfo = computed(() => data.value?.tokenRefresh ?? null);
</script>

<template>
  <div class="page">
    <div class="row">
      <div class="spacer" />
      <n-button size="small" quaternary :loading="loading" @click="refresh(true)">
        {{ t("common.refresh") }}
      </n-button>
    </div>

    <n-alert v-if="health && !loading" :type="health.type" :bordered="false">
      {{ health.text }}
    </n-alert>

    <div v-if="loading && !data" class="auto-grid">
      <n-skeleton v-for="i in 4" :key="i" height="96px" :sharp="false" />
    </div>

    <template v-else-if="data">
      <!-- 四个关键数：号池、Key、今日请求、今日 token -->
      <n-grid cols="1 480:2 900:4" responsive="screen" :x-gap="14" :y-gap="14" item-responsive>
        <n-gi>
          <n-card size="small" hoverable>
            <n-statistic :label="t('overview.poolTotal')" :value="data.pool.total">
              <template #suffix>
                <span class="dim" style="font-size: 12px;">/ {{ data.pool.active }} {{ t('overview.poolActive') }}</span>
              </template>
            </n-statistic>
          </n-card>
        </n-gi>
        <n-gi>
          <n-card size="small" hoverable>
            <n-statistic :label="t('overview.keys')" :value="data.keys" />
          </n-card>
        </n-gi>
        <n-gi>
          <n-card size="small" hoverable>
            <n-statistic :label="t('overview.todayRequests')" :value="data.today.requests" />
          </n-card>
        </n-gi>
        <n-gi>
          <n-card size="small" hoverable>
            <n-statistic :label="t('overview.todayTokens')" :value="data.today.tokens" />
          </n-card>
        </n-gi>
      </n-grid>

      <n-grid cols="1 860:2" responsive="screen" :x-gap="14" :y-gap="14" item-responsive>
        <!-- 号池构成 -->
        <n-gi>
          <n-card size="small" :title="t('overview.poolTitle')">
            <div v-if="poolRows.length" class="stack">
              <div v-for="r in poolRows" :key="r.key" class="pool-row">
                <div class="pool-head">
                  <span>{{ r.label }}</span>
                  <span class="num dim">{{ r.n }}</span>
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

        <!-- 上游与策略 -->
        <n-gi>
          <n-card size="small" :title="t('overview.policy')">
            <n-descriptions :column="1" label-placement="left" size="small" bordered>
              <n-descriptions-item :label="t('overview.publicUrl')">
                <span class="mono">{{ data.publicUrl || t("overview.notSet") }}</span>
              </n-descriptions-item>
              <n-descriptions-item :label="t('overview.upstream')">
                <span class="mono">{{ data.upstreamBase }}</span>
              </n-descriptions-item>
              <n-descriptions-item :label="t('overview.guard')">
                <n-tag size="small" :bordered="false" type="info">{{ data.guardMode }}</n-tag>
                <n-tag size="small" :bordered="false" style="margin-left: 6px;">{{ t("overview.stego") }} {{ data.stegoMode }}</n-tag>
              </n-descriptions-item>
              <n-descriptions-item :label="t('overview.injectMissing')">
                <n-tag size="small" :bordered="false" :type="data.injectMissing ? 'warning' : 'default'">
                  {{ data.injectMissing ? t("common.enabled") : t("common.disabled") }}
                </n-tag>
              </n-descriptions-item>
            </n-descriptions>
          </n-card>
        </n-gi>
      </n-grid>

      <!-- 令牌刷新 -->
      <n-card v-if="refreshInfo" size="small" :title="t('overview.tokenRefresh')">
        <n-space align="center" :size="8" style="margin-bottom: 10px;">
          <n-tag size="small" :bordered="false" :type="refreshInfo.enabled ? 'success' : 'default'">
            {{ refreshInfo.enabled ? t("overview.refreshEnabled") : t("overview.refreshDisabled") }}
          </n-tag>
          <span class="dim" style="font-size: 12px;">
            {{ t("overview.interval") }} {{ refreshInfo.intervalSec }}s · {{ t("overview.lead") }} {{ refreshInfo.leadSec }}s
          </span>
        </n-space>
        <n-descriptions :column="isMobile ? 1 : 3" size="small" label-placement="top">
          <n-descriptions-item :label="t('overview.lastRun')">
            <n-tooltip>
              <template #trigger>
                <span>{{ timeAgo(t, refreshInfo.lastRunAt, now) }}</span>
              </template>
              {{ refreshInfo.lastRunAt ? fmtTime(refreshInfo.lastRunAt, true) : t("overview.never") }}
            </n-tooltip>
          </n-descriptions-item>
          <n-descriptions-item :label="t('overview.lastResult')">
            <n-tag size="small" :bordered="false" type="success">+{{ refreshInfo.lastRefreshed }}</n-tag>
            <n-tag size="small" :bordered="false" :type="refreshInfo.lastFailed ? 'error' : 'default'" style="margin-left: 6px;">
              -{{ refreshInfo.lastFailed }}
            </n-tag>
          </n-descriptions-item>
          <n-descriptions-item :label="t('overview.requestPathRefreshes')">
            <span class="num">{{ refreshInfo.requestPathRefreshes }}</span>
          </n-descriptions-item>
        </n-descriptions>
        <n-alert v-if="refreshInfo.lastError" type="error" :bordered="false" style="margin-top: 10px; font-size: 12px;">
          {{ refreshInfo.lastError }}
        </n-alert>
      </n-card>
    </template>
  </div>
</template>

<style scoped>
.pool-row {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.pool-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12.5px;
}
</style>
