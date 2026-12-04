<script setup lang="ts">
import { computed, onMounted } from "vue";
import { useI18n } from "vue-i18n";
import { NCard, NGi, NGrid, NSpace, NSpin, NTag, NText } from "naive-ui";

import PageHeader from "../components/PageHeader.vue";
import StatGrid from "../components/StatGrid.vue";
import { useAsync } from "../composables/useAsync";
import { useNow } from "../composables/useNow";
import { timeAgo } from "../utils/format";
import { get } from "../api/client";

interface Overview {
  publicUrl: string;
  guardMode: string;
  stegoMode: string;
  injectMissing: boolean;
  upstreamBase: string;
  keys: number;
  pool: { total: number; active: number; cooling: number; exhausted: number; disabled: number; error: number };
  today: { requests: number; tokens: number };
  tokenRefresh: {
    enabled: boolean; intervalSec: number; leadSec: number; lastRunAt: number | null;
    lastRefreshed: number; lastFailed: number; lastError: string | null; requestPathRefreshes: number;
  };
}

const { t } = useI18n();
const now = useNow();
const { data, loading, error, run } = useAsync(() => get<Overview>("/overview"));
const load = (): Promise<unknown> => run();

const cards = computed(() => {
  const p = data.value?.pool;
  if (!p) return [];
  return [
    { label: t("overview.poolTotal"), value: p.total },
    { label: t("overview.poolActive"), value: p.active },
    { label: t("overview.poolCooling"), value: p.cooling },
    { label: t("overview.poolExhausted"), value: p.exhausted },
    { label: t("overview.poolError"), value: p.error },
    { label: t("overview.poolDisabled"), value: p.disabled },
    { label: t("overview.keys"), value: data.value?.keys ?? 0 },
    { label: t("overview.todayRequests"), value: data.value?.today.requests ?? 0 }
  ];
});

onMounted(() => void load());
</script>

<template>
  <page-header :title="t('overview.title')" :subtitle="t('overview.subtitle')" :loading="loading" :error="!!error" />

  <n-spin :show="loading">
    <stat-grid :items="cards" />

    <n-grid :cols="2" :x-gap="12" :y-gap="12" style="margin-top: 12px;" responsive="screen" item-responsive>
      <n-gi>
        <n-card :title="t('overview.policy')" size="small">
          <n-space vertical size="small">
            <n-text depth="3">{{ t('overview.publicUrl') }}: {{ data?.publicUrl || t('overview.notSet') }}</n-text>
            <n-text depth="3">{{ t('overview.upstream') }}: {{ data?.upstreamBase }}</n-text>
            <n-space size="small">
              <n-tag size="small" type="info">{{ t('overview.guard') }} {{ data?.guardMode }}</n-tag>
              <n-tag size="small" type="warning">{{ t('overview.stego') }} {{ data?.stegoMode }}</n-tag>
              <n-tag size="small" :type="data?.injectMissing ? 'success' : 'default'">
                {{ t('overview.injectMissing') }} {{ data?.injectMissing ? t('common.enabled') : t('common.disabled') }}
              </n-tag>
            </n-space>
          </n-space>
        </n-card>
      </n-gi>

      <n-gi>
        <n-card :title="t('overview.tokenRefresh')" size="small">
          <n-space vertical size="small">
            <n-space size="small" align="center">
              <n-tag size="small" :type="data?.tokenRefresh.enabled ? 'success' : 'default'">
                {{ data?.tokenRefresh.enabled ? t('overview.refreshEnabled') : t('overview.refreshDisabled') }}
              </n-tag>
              <n-text depth="3" style="font-size: 12px;">
                {{ t('overview.interval', { n: data?.tokenRefresh.intervalSec ?? 0 }) }} ·
                {{ t('overview.lead', { n: data?.tokenRefresh.leadSec ?? 0 }) }}
              </n-text>
            </n-space>
            <n-text depth="3" style="font-size: 12px;">
              {{ t('overview.lastRun') }}: {{ timeAgo(t, data?.tokenRefresh.lastRunAt ?? null, now) }}
            </n-text>
            <n-text depth="3" style="font-size: 12px;">
              {{ t('overview.lastResult', { ok: data?.tokenRefresh.lastRefreshed ?? 0, bad: data?.tokenRefresh.lastFailed ?? 0 }) }}
            </n-text>
            <n-text
              v-if="(data?.tokenRefresh.requestPathRefreshes ?? 0) > 0"
              type="warning" style="font-size: 12px;"
            >
              {{ t('overview.requestPathRefreshes', { n: data?.tokenRefresh.requestPathRefreshes }) }}
            </n-text>
            <n-text v-if="data?.tokenRefresh.lastError" type="error" style="font-size: 12px;">
              {{ data?.tokenRefresh.lastError }}
            </n-text>
          </n-space>
        </n-card>
      </n-gi>
    </n-grid>
  </n-spin>
</template>
