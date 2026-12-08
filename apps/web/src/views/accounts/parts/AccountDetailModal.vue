<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import {
  NDivider, NModal, NProgress, NSpace, NStatistic, NTag, NTooltip
} from "naive-ui";

import CopyField from "@/components/CopyField.vue";
import StatusTag from "@/components/StatusTag.vue";
import { useNow } from "@/composables/useNow";
import { fmtTime, remainingText } from "@/utils/format";
import { fmtUsd } from "@/utils/money";
import { usageLabel, usagePct, usageTone } from "@/utils/usage";
import { planLabel, planTone } from "@/utils/plan";
import { get } from "@/api/client";
import type { Account } from "../types";

/**
 * 账号详情。
 *
 * 分层：头部（谁 + 什么状态）→ 两个大数（跑得多不多、错得多不多）→
 * 分组的明细（凭据 / 时间 / 额度）。用 divider 分组、statistic 出数字，
 * 都是 naive-ui 原生件，跟面板其它弹窗一致。
 */
const props = defineProps<{ account: Account | null }>();

/** 额度洞察：1% 额度值多少钱、预计什么时候耗尽（样本不足时后端给 null，面板就不显示数字） */
interface InsightWindow {
  window: string;
  utilization: number;
  capacityMicroUsd: number | null;
  usedMicroUsd: number;
  samples: number;
  exhaustAt: number | null;
}
const insight = ref<InsightWindow[]>([]);

watch(
  () => props.account?.id,
  async (id) => {
    insight.value = [];
    if (!id) return;
    try {
      const r = await get<{ windows: InsightWindow[] }>("/usage/insight/one?id=" + id);
      insight.value = (r as unknown as { windows: InsightWindow[] }).windows ?? [];
    } catch {
      /* 洞察是附加信息，取不到就不显示 */
    }
  },
  { immediate: true }
);
const { t } = useI18n();
const now = useNow();
const show = defineModel<boolean>("show", { default: false });

const windows = computed(() => {
  const w = props.account?.usage?.windows ?? {};
  return Object.entries(w).map(([name, v]) => ({ name, ...v }));
});

const errorRate = computed(() => {
  const a = props.account;
  if (!a || !a.requestCount) return "0";
  return String(Math.round((a.errorCount / a.requestCount) * 100));
});

const initials = computed(() => (props.account?.label ?? "?").trim().slice(0, 2).toUpperCase());

const hasDevice = computed(() => !!props.account?.deviceId);
const hasKey = computed(() => !!props.account?.apiKeyPreview);

function pct(w: { name: string }): number {
  const v = usagePct(w as never);
  return Math.max(0, Math.min(100, v));
}

function relTime(sec: number | null | undefined): string {
  if (!sec) return "—";
  return fmtTime(sec * 1000);
}

function untilText(sec: number | null | undefined): string {
  if (!sec) return "";
  return remainingText(t, sec, now.value);
}
</script>

<template>
  <n-modal
    v-model:show="show"
    preset="card"
    :title="account?.label ?? t('accounts.detailTitle')"
    style="width: 600px"
    :bordered="false"
  >
    <template v-if="account">
      <!-- 头部：谁 + 什么状态 -->
      <div class="acct-head">
        <span class="acct-avatar">{{ initials }}</span>
        <div class="acct-head-main">
          <div class="acct-head-line">
            <status-tag :status="account.status" />
            <n-tag size="small" :bordered="false" type="default">{{ account.kind }}</n-tag>
            <n-tag
              v-if="planLabel(account.plan ?? account.usage?.subscriptionType)"
              size="small"
              :bordered="false"
              :type="planTone(account.plan ?? account.usage?.subscriptionType)"
            >
              {{ planLabel(account.plan ?? account.usage?.subscriptionType) }}
            </n-tag>
            <n-tag v-if="account.deviceIdShared" size="small" :bordered="false" type="warning">
              {{ t("accounts.sharedDevice") }}
            </n-tag>
          </div>
          <div class="acct-email mono">{{ account.email ?? account.id }}</div>
        </div>
      </div>

      <!-- 两个大数 -->
      <div class="acct-stats">
        <n-statistic :label="t('accounts.detailRequests')" :value="account.requestCount" />
        <n-statistic :label="t('accounts.detailErrors')" :value="account.errorCount">
          <template #suffix>
            <span class="acct-rate" :class="{ bad: Number(errorRate) > 5 }">{{ errorRate }}%</span>
          </template>
        </n-statistic>

      </div>

      <n-divider style="margin: 14px 0 10px">{{ t("accounts.detailCredentials") }}</n-divider>

      <div class="acct-fields">
        <div class="acct-field">
          <span class="acct-field-k">{{ t("accounts.detailKeyFile") }}</span>
          <copy-field v-if="hasKey" :value="account.apiKeyPreview!" />
          <span v-else class="dim">—</span>
        </div>
        <div class="acct-field">
          <span class="acct-field-k">{{ t("accounts.detailDevice") }}</span>
          <copy-field v-if="hasDevice" :value="account.deviceId!" />
          <span v-else class="dim">—</span>
        </div>
      </div>

      <n-divider style="margin: 14px 0 10px">{{ t("accounts.detailTimeline") }}</n-divider>

      <div class="acct-fields acct-fields-col">
        <div class="acct-field">
          <span class="acct-field-k">{{ t("accounts.detailExpires") }}</span>
          <span class="num">{{ account.expiresAt ? relTime(account.expiresAt) : "—" }}</span>
        </div>
        <div class="acct-field">
          <span class="acct-field-k">{{ t("accounts.detailCooldown") }}</span>
          <span :class="{ num: !!account.cooldownUntil }">
            {{ account.cooldownUntil ? relTime(account.cooldownUntil) : "—" }}
            <n-tooltip v-if="account.cooldownUntil">
              <template #trigger><span class="dim acct-rel">（{{ untilText(account.cooldownUntil) }}）</span></template>
              {{ fmtTime(account.cooldownUntil * 1000, true) }}
            </n-tooltip>
          </span>
        </div>
        <div class="acct-field">
          <span class="acct-field-k">{{ t("accounts.detailExhausted") }}</span>
          <span :class="{ num: !!account.exhaustedUntil }">
            {{ account.exhaustedUntil ? relTime(account.exhaustedUntil) : "—" }}
            <n-tooltip v-if="account.exhaustedUntil">
              <template #trigger><span class="dim acct-rel">（{{ untilText(account.exhaustedUntil) }}）</span></template>
              {{ fmtTime(account.exhaustedUntil * 1000, true) }}
            </n-tooltip>
          </span>
        </div>
        <div v-if="account.lastError" class="acct-field acct-wide">
          <span class="acct-field-k">{{ t("accounts.detailLastError") }}</span>
          <span class="mono acct-err-text">{{ account.lastError }}</span>
        </div>
      </div>

      <n-divider style="margin: 14px 0 10px">{{ t("accounts.detailWindows") }}</n-divider>

      <div v-if="windows.length" class="acct-windows">
        <div v-for="w in windows" :key="w.name" class="acct-win">
          <div class="acct-win-head">
            <span class="acct-win-name">{{ usageLabel(w.name, w, t) }}</span>
            <span class="acct-win-pct num" :class="'tone-' + usageTone(pct(w))">{{ pct(w) }}%</span>
          </div>
          <n-progress
            type="line"
            :percentage="pct(w)"
            :status="usageTone(pct(w))"
            :height="7"
            :border-radius="4"
            :show-indicator="false"
          />
          <div class="acct-win-foot dim">
            {{ w.resetsAt ? relTime(w.resetsAt) + " 重置" : "" }}
          </div>
        </div>
      </div>
      <div v-else class="dim" style="font-size: 12.5px">{{ t("accounts.detailNoWindows") }}</div>

      <!-- 额度洞察：1% 值多少钱、大概什么时候用完 -->
      <template v-if="insight.some((i) => i.capacityMicroUsd || i.exhaustAt)">
        <n-divider style="margin: 14px 0 10px">{{ t("accounts.detailInsight") }}</n-divider>
        <div class="acct-windows">
          <div v-for="w in insight" :key="w.window" class="acct-win">
            <div class="acct-win-head">
              <span class="acct-win-name">{{ usageLabel(w.window, { utilization: w.utilization / 100, resetsAt: null }, t) }}</span>
              <span class="dim" style="font-size: 11.5px">
                <template v-if="w.capacityMicroUsd">
                  {{ t("accounts.insightCapacity") }} {{ fmtUsd(w.capacityMicroUsd) }}
                </template>
                <template v-else>{{ t("accounts.insightNoSample") }}</template>
              </span>
            </div>
            <div v-if="w.exhaustAt" class="acct-win-foot dim">
              {{ t("accounts.insightExhaustAt") }} {{ fmtTime(w.exhaustAt * 1000) }}
            </div>
            <div class="acct-win-foot dim">
              {{ t("accounts.insightUsed") }} {{ fmtUsd(w.usedMicroUsd) }}
              <template v-if="w.samples > 0"> · {{ t("accounts.insightSamples", { n: w.samples }) }}</template>
            </div>
          </div>
        </div>
      </template>
    </template>
  </n-modal>
</template>
