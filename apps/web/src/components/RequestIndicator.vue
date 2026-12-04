<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { NSpin, NText, NTooltip } from "naive-ui";

import { requestState } from "../api/client";

/**
 * 右上角的 loading 图标。
 *
 * 有请求在飞时转圈并显示个数（并发时能看出是 1 个还是 3 个），
 * 鼠标悬停给出最后一个请求与耗时 —— 排查「点了一下没反应」时最有用。
 */
const { t } = useI18n();

const busy = computed(() => requestState.pending > 0);
const tip = computed(() =>
  requestState.label
    ? t("common.inflight", { n: requestState.pending }) + "\n" +
      requestState.label + (requestState.lastMs ? " · " + requestState.lastMs + " ms" : "")
    : t("common.idle")
);
</script>

<template>
  <n-tooltip trigger="hover" placement="bottom">
    <template #trigger>
      <div class="cg-inflight">
        <n-spin v-if="busy" :size="14" />
        <n-text v-if="busy" depth="3" style="font-size: 12px;">{{ requestState.pending }}</n-text>
      </div>
    </template>
    <span style="white-space: pre-line;">{{ tip }}</span>
  </n-tooltip>
</template>
