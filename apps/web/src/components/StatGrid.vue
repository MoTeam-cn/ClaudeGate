<script setup lang="ts">
import { NCard, NGi, NGrid, NStatistic } from "naive-ui";

/**
 * 一排统计卡。概览页与号池页都在用同样的「标题 + 数字」块。
 */
defineProps<{ items: Array<{ label: string; value: number | string }>; cols?: number }>();
</script>

<template>
  <n-grid :cols="cols ?? 4" :x-gap="12" :y-gap="12" responsive="screen" item-responsive>
    <n-gi v-for="it in items" :key="it.label">
      <n-card size="small">
        <n-statistic :label="it.label" :value="it.value" />
      </n-card>
    </n-gi>
  </n-grid>
</template>
