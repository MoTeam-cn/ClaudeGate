<script setup lang="ts">
import RequestBar from "./RequestBar.vue";

/**
 * 页面标题栏。八个页面原本各写一遍同样的 div + 两个 span。
 * 顺带把「这一页正在取数」的进度条挂在标题下面 —— 每个页面都要，就不用各写一次。
 */
defineProps<{ title: string; subtitle?: string; loading?: boolean; error?: boolean }>();
</script>

<template>
  <div class="cg-page-head">
    <span class="cg-page-head__title">{{ title }}</span>
    <span v-if="subtitle" class="cg-page-head__sub">{{ subtitle }}</span>
  </div>
  <request-bar :active="!!loading" :error="error" />
</template>
