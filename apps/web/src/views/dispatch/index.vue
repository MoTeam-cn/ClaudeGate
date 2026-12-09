<script setup lang="ts">
import { useI18n } from "vue-i18n";
import { NAlert } from "naive-ui";

import StickyBoard from "@/components/StickyBoard.vue";

/**
 * 调度。
 *
 * 之前这块塞在概览里，占了半屏 —— 但它不是「一眼要看的东西」，
 * 而是「出问题才翻的东西」。单独一页：进去就是全部会话、全部账号，
 * 拖一下就能改绑。
 */
const { t } = useI18n();
</script>

<template>
  <div class="page">
    <n-alert type="info" :bordered="false" class="dispatch-tip">
      {{ t("dispatch.tip") }}
    </n-alert>
    <div data-tour="dispatch-board">
      <sticky-board />
    </div>
  </div>
</template>
