<script setup lang="ts">
import { computed, onMounted } from "vue";
import { useI18n } from "vue-i18n";
import { NAlert, NCard, NTag } from "naive-ui";

import { get } from "@/api/client";
import { useAsync } from "@/composables/useAsync";
import { fmtTime } from "@/utils/format";

/**
 * 价目表来源提示。
 *
 * 账本里的金额完全取决于这张表，所以「价从哪来、什么时候的」必须摊在页面上，
 * 而不是藏进设置页。超过 7 天没更新就标黄。
 */
interface PricingState {
  source: "compiled" | "cached" | "remote" | "override";
  asOf: number | null;
  sourceUrl: string;
  models: number;
  overrides: number;
  lastFetchAt: number | null;
  lastError: string | null;
  stale: boolean;
}

const { t } = useI18n();
const { data, run } = useAsync(() => get<{ state: PricingState }>("/pricing"));
const st = computed(() => data.value?.state ?? null);

const tone = computed(() => (st.value?.stale ? "warning" : "default"));
const sourceText = computed(() => {
  const s = st.value;
  if (!s) return "";
  const key =
    s.source === "override"
      ? "usage.priceSourceOverride"
      : s.source === "cached" || s.source === "remote"
        ? "usage.priceSourceSynced"
        : "usage.priceSourceBuiltin";
  return t(key);
});

onMounted(() => void run({ silent: true }));
</script>

<template>
  <n-card v-if="st" size="small" :title="t('usage.priceTitle')">
    <div class="row" style="gap: 8px; flex-wrap: wrap; align-items: center">
      <n-tag size="small" :bordered="false" :type="tone">{{ sourceText }}</n-tag>
      <span class="dim" style="font-size: 12.5px">
        {{ t("usage.priceModels", { n: st.models }) }}
        <template v-if="st.overrides"> · {{ t("usage.priceOverrides", { n: st.overrides }) }}</template>
      </span>
    </div>
    <div class="cell-sub" style="margin-top: 6px">
      {{ t("usage.priceAsOf") }}：{{ st.asOf ? fmtTime(st.asOf, true) : "—" }}
      <template v-if="st.lastFetchAt"> · {{ t("usage.priceFetched") }} {{ fmtTime(st.lastFetchAt, true) }}</template>
    </div>
    <n-alert v-if="st.lastError" type="warning" :bordered="false" style="margin-top: 8px; font-size: 12.5px">
      {{ t("usage.priceError") }}：{{ st.lastError }}
    </n-alert>
  </n-card>
</template>
