<script setup lang="ts">
/**
 * 页面标题行：左边标题 + 说明，右边放操作。
 * 和旧版 PageHeader 的区别是它**不再自己画进度条** ——
 * 请求进度统一走顶部那条全局条，页内不再重复一份。
 */
defineProps<{ title: string; subtitle?: string }>();
</script>

<template>
  <div class="page-title">
    <div class="page-title-text">
      <h2>{{ title }}</h2>
      <div v-if="subtitle" class="dim page-title-sub">{{ subtitle }}</div>
    </div>
    <div class="row">
      <slot />
    </div>
  </div>
</template>
