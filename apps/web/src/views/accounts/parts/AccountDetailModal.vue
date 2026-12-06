<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { NDescriptions, NDescriptionsItem, NModal, NProgress, NSpace, NTag } from "naive-ui";

import StatusTag from "@/components/StatusTag.vue";

import { fmtTime, remainingText } from "@/utils/format";
import { usageLabel, usagePct } from "@/utils/usage";
import { useNow } from "@/composables/useNow";
import type { Account } from "../types";

/**
 * 账号详情。
 *
 * 用 naive-ui 原生件拼：preset="card" 的弹窗 + descriptions + progress。
 * 兄弟弹窗（添加账号、批量导入）都是这个路子，这里不另起一套视觉语言 ——
 * 自定义渐变/发光那种东西跟面板整体不搭，看着像贴上去的。
 * 入场动效交给 n-modal 自带的过渡，不额外写动画。
 */
const props = defineProps<{ account: Account | null }>();
const { t } = useI18n();
const now = useNow();
const show = defineModel<boolean>("show", { default: false });

const windows = computed(() => {
  const w = props.account?.usage?.windows ?? {};
  return Object.entries(w).map(([name, v]) => ({ name, ...v }));
});

const errorRate = computed(() => {
  const a = props.account;
  if (!a || !a.requestCount) return "—";
  return Math.round((a.errorCount / a.requestCount) * 100) + "%";
});

function pct(w: { name: string }): number {
  const v = usagePct(w as never);
  return Math.max(0, Math.min(100, v));
}

/** 用量越高越该盯：85% 以上按错误色，60% 以上按警告色，其余正常 */
function progressStatus(v: number): "success" | "warning" | "error" {
  if (v >= 85) return "error";
  if (v >= 60) return "warning";
  return "success";
}

function resetText(sec: number | null | undefined): string {
  if (!sec) return "—";
  return fmtTime(sec * 1000) + "（" + remainingText(t, sec, now.value) + "）";
}
</script>

<template>
  <n-modal
    v-model:show="show"
    preset="card"
    :title="account?.label ?? t('accounts.detailTitle')"
    style="width: 560px"
    :bordered="false"
  >
    <template v-if="account">
      <n-space :size="8" align="center" style="margin-bottom: 14px">
        <status-tag :status="account.status" />
        <n-tag size="small" :bordered="false">{{ account.kind }}</n-tag>
        <n-tag v-if="account.deviceIdShared" size="small" type="warning" :bordered="false">
          {{ t("accounts.sharedDevice") }}
        </n-tag>
        <span class="dim mono" style="font-size: 12px">{{ account.email ?? account.id }}</span>
      </n-space>

      <n-descriptions :column="2" label-placement="left" size="small" bordered>
        <n-descriptions-item :label="t('accounts.detailKind')">{{ account.kind }}</n-descriptions-item>
        <n-descriptions-item :label="t('accounts.detailRequests')">{{ account.requestCount }}</n-descriptions-item>
        <n-descriptions-item :label="t('accounts.detailErrors')">
          {{ account.errorCount }}
          <span class="dim" style="margin-left: 6px">{{ errorRate }}</span>
        </n-descriptions-item>
        <n-descriptions-item :label="t('accounts.detailExpires')">
          {{ account.expiresAt ? fmtTime(account.expiresAt * 1000) : "—" }}
        </n-descriptions-item>
        <n-descriptions-item :label="t('accounts.detailCooldown')">
          {{ account.cooldownUntil ? resetText(account.cooldownUntil) : "—" }}
        </n-descriptions-item>
        <n-descriptions-item :label="t('accounts.detailExhausted')">
          {{ account.exhaustedUntil ? resetText(account.exhaustedUntil) : "—" }}
        </n-descriptions-item>
        <n-descriptions-item :label="t('accounts.detailEmail')" :span="2">
          {{ account.email ?? "—" }}
        </n-descriptions-item>
        <n-descriptions-item :label="t('accounts.detailKeyFile')" :span="2">
          <span class="mono">{{ account.apiKeyPreview ?? "—" }}</span>
        </n-descriptions-item>
        <n-descriptions-item :label="t('accounts.detailDevice')" :span="2">
          <span class="mono">{{ account.deviceId ?? "—" }}</span>
        </n-descriptions-item>
        <n-descriptions-item :label="t('accounts.detailLastError')" :span="2">
          <span class="mono">{{ account.lastError ?? "—" }}</span>
        </n-descriptions-item>
      </n-descriptions>

      <div class="field-label" style="margin-top: 16px">{{ t("accounts.detailWindows") }}</div>
      <div v-for="w in windows" :key="w.name" class="usage-row">
        <div class="usage-row-head">
          <span>{{ usageLabel(w.name, w) }}</span>
          <span class="dim">{{ pct(w) }}% · {{ w.resetsAt ? resetText(w.resetsAt) : "—" }}</span>
        </div>
        <n-progress
          :percentage="pct(w)"
          :status="progressStatus(pct(w))"
          :height="6"
          :show-indicator="false"
          :border-radius="3"
        />
      </div>
      <div v-if="!windows.length" class="dim" style="font-size: 12.5px">
        {{ t("accounts.detailNoWindows") }}
      </div>
    </template>
  </n-modal>
</template>
