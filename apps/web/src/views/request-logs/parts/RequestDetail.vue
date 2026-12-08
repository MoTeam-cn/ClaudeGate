<script setup lang="ts">
import { computed, watch } from "vue";
import { useI18n } from "vue-i18n";
import { NDescriptions, NDescriptionsItem, NDrawer, NDrawerContent, NTag, NSpin, NAlert } from "naive-ui";

import { get } from "@/api/client";
import { useAsync } from "@/composables/useAsync";
import { fmtTime } from "@/utils/format";
import { fmtUsd } from "@/utils/money";

/**
 * 请求下钻。
 *
 * 用抽屉不用弹窗：日志是「一条接一条看」的，抽屉不遮挡列表，关掉还能接着点下一条。
 * 四块内容：基本、token 与金额、上游回执。
 */
const props = defineProps<{ id: string | null }>();
const show = defineModel<boolean>("show", { default: false });
const { t } = useI18n();

const { data, loading, error, run } = useAsync(() =>
  props.id
    ? get<{ row: Record<string, unknown>; cost: { microUsd: number; unpriced: boolean } }>("/logs/request?id=" + props.id)
    : Promise.resolve(null as never)
);

const row = computed(() => data.value?.row ?? null);
const cost = computed(() => data.value?.cost ?? null);

function val(k: string): string {
  const v = row.value?.[k];
  if (v === null || v === undefined || v === "") return "—";
  return String(v);
}

/* 打开或换行时才取数 —— useAsync 只在 setup 跑一次，所以要自己 watch */
watch(
  () => [props.id, show.value],
  ([id, open]) => {
    if (id && open) void run();
  },
  { immediate: true }
);

function reload(): void {
  if (props.id) void run();
}
defineExpose({ reload });
</script>

<template>
  <n-drawer v-model:show="show" :width="520" placement="right">
    <n-drawer-content :title="t('requestLogs.detailTitle')" closable>
      <n-spin :show="loading">
        <n-alert v-if="error" type="error" :bordered="false" style="margin-bottom: 10px">{{ error }}</n-alert>

        <template v-if="row">
          <n-descriptions bordered size="small" :column="1" label-placement="left" :label-style="{ width: '110px' }">
            <n-descriptions-item :label="t('requestLogs.colTime')">
              {{ fmtTime(Number(row.ts), true) }}
            </n-descriptions-item>
            <n-descriptions-item :label="t('requestLogs.colPath')">
              <span class="mono">{{ val("method") }} {{ val("path") }}</span>
            </n-descriptions-item>
            <n-descriptions-item :label="t('requestLogs.colStatus')">
              <n-tag size="tiny" :bordered="false" :type="Number(row.status) >= 400 ? 'error' : 'success'">
                {{ val("status") }} · {{ val("outcome") }}
              </n-tag>
            </n-descriptions-item>
            <n-descriptions-item :label="t('requestLogs.colDuration')">{{ val("duration_ms") }} ms</n-descriptions-item>
            <n-descriptions-item :label="t('requestLogs.colKey')">{{ val("api_key_name") }}</n-descriptions-item>
            <n-descriptions-item :label="t('requestLogs.colAccount')">{{ val("account_label") }}</n-descriptions-item>
            <n-descriptions-item label="Model">
              {{ val("model") }}<template v-if="row.upstream_model"> → {{ String(row.upstream_model) }}</template>
            </n-descriptions-item>
            <n-descriptions-item label="Client">
              <span class="mono dim">{{ val("client_ip") }}</span>
            </n-descriptions-item>
          </n-descriptions>

          <div class="detail-sec">{{ t("requestLogs.detailTokens") }}</div>
          <n-descriptions bordered size="small" :column="2" label-placement="left" :label-style="{ width: '80px' }">
            <n-descriptions-item label="input">{{ val("prompt_tokens") }}</n-descriptions-item>
            <n-descriptions-item label="output">{{ val("completion_tokens") }}</n-descriptions-item>
            <n-descriptions-item label="cache w">{{ val("cache_creation_tokens") }}</n-descriptions-item>
            <n-descriptions-item label="cache r">{{ val("cache_read_tokens") }}</n-descriptions-item>
            <n-descriptions-item :label="t('usage.colCost')" :span="2">
              <span class="num">{{ cost ? fmtUsd(cost.microUsd) : "—" }}</span>
              <n-tag v-if="cost?.unpriced" size="tiny" :bordered="false" type="warning" style="margin-left: 6px">
                {{ t("usage.unpriced", { n: 1 }) }}
              </n-tag>
            </n-descriptions-item>
          </n-descriptions>

          <div class="detail-sec">{{ t("requestLogs.detailUpstream") }}</div>
          <n-descriptions bordered size="small" :column="1" label-placement="left" :label-style="{ width: '110px' }">
            <n-descriptions-item :label="t('requestLogs.detailReqId')">
              <span class="mono">{{ val("upstream_request_id") }}</span>
            </n-descriptions-item>
            <n-descriptions-item v-if="row.rate_limit_snapshot" :label="t('requestLogs.detailRate')">
              <pre class="detail-pre">{{ String(row.rate_limit_snapshot) }}</pre>
            </n-descriptions-item>
            <n-descriptions-item v-if="row.error_message" :label="t('requestLogs.colError')">
              <pre class="detail-pre detail-err">{{ String(row.error_message) }}</pre>
            </n-descriptions-item>
          </n-descriptions>
        </template>
        <div v-else-if="!loading" class="dim" style="font-size: 12.5px">{{ t("requestLogs.detailEmpty") }}</div>
      </n-spin>
    </n-drawer-content>
  </n-drawer>
</template>
