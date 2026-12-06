<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { NDescriptions, NDescriptionsItem, NModal, NSpace, NTag } from "naive-ui";

import { fmtTime, remainingText } from "@/utils/format";
import { usageLabel, usagePct } from "@/utils/usage";
import { useNow } from "@/composables/useNow";
import type { Account } from "../types";

/**
 * 账号详情：一个号的所有字段落在这一个弹窗里，行内不用挤第八列。
 * 只读 —— 操作都走行内按钮/⋯ 菜单，这里只看。
 */
const props = defineProps<{ account: Account | null }>();
const { t } = useI18n();
const now = useNow();
const show = defineModel<boolean>("show", { default: false });

const windows = computed(() => {
  const w = props.account?.usage?.windows ?? {};
  return Object.entries(w).map(([name, v]) => ({ name, ...v }));
});

function pctText(v: number | null | undefined): string {
  return v === null || v === undefined ? "—" : v + "%";
}

function resetText(sec: number | null | undefined): string {
  if (!sec) return "—";
  return fmtTime(sec * 1000) + "（" + remainingText(t, sec, now.value) + "）";
}
</script>

<template>
  <n-modal v-model:show="show" preset="card" :title="account?.label ?? t('accounts.detailTitle')"
    style="width: 560px" :bordered="false">
    <template v-if="account">
      <n-descriptions :column="2" label-placement="left" size="small" bordered>
        <n-descriptions-item :label="t('accounts.colStatus')">
          <n-tag size="tiny" :bordered="false">{{ account.status }}</n-tag>
        </n-descriptions-item>
        <n-descriptions-item :label="t('accounts.detailKind')">{{ account.kind }}</n-descriptions-item>
        <n-descriptions-item :label="t('accounts.detailEmail')">{{ account.email ?? "—" }}</n-descriptions-item>
        <n-descriptions-item :label="t('accounts.detailExpires')">
          {{ account.expiresAt ? fmtTime(account.expiresAt) : "—" }}
        </n-descriptions-item>
        <n-descriptions-item :label="t('accounts.detailCooldown')">
          {{ account.cooldownUntil ? resetText(account.cooldownUntil) : "—" }}
        </n-descriptions-item>
        <n-descriptions-item :label="t('accounts.detailExhausted')">
          {{ account.exhaustedUntil ? resetText(account.exhaustedUntil) : "—" }}
        </n-descriptions-item>
        <n-descriptions-item :label="t('accounts.detailRequests')">{{ account.requestCount }}</n-descriptions-item>
        <n-descriptions-item :label="t('accounts.detailErrors')">{{ account.errorCount }}</n-descriptions-item>
        <n-descriptions-item :label="t('accounts.detailKeyFile')" :span="2">
          <span class="mono">{{ account.apiKeyPreview ?? "—" }}</span>
        </n-descriptions-item>
        <n-descriptions-item :label="t('accounts.detailDevice')" :span="2">
          <span class="mono">{{ account.deviceId ?? "—" }}</span>
          <n-tag v-if="account.deviceIdShared" size="tiny" :bordered="false" style="margin-left: 8px">
            {{ t("accounts.sharedDevice") }}
          </n-tag>
        </n-descriptions-item>
        <n-descriptions-item :label="t('accounts.detailLastError')" :span="2">
          <span class="mono">{{ account.lastError ?? "—" }}</span>
        </n-descriptions-item>
      </n-descriptions>

      <div class="field-label" style="margin-top: 16px">{{ t("accounts.detailWindows") }}</div>
      <n-space vertical :size="8">
        <div v-for="w in windows" :key="w.name" class="row" style="gap: 12px">
          <span class="mono" style="width: 120px">{{ usageLabel(w.name, w) }}</span>
          <span>{{ pctText(usagePct(w)) }}</span>
          <span class="dim">{{ resetText(w.resetsAt) }}</span>
        </div>
        <span v-if="!windows.length" class="dim">{{ t("accounts.detailNoWindows") }}</span>
      </n-space>
    </template>
  </n-modal>
</template>
