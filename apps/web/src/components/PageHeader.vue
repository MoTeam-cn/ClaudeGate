<script setup lang="ts">
/**
 * 页面标题栏。六个页面原本各写一遍同样的 div + 两个 span。
 */
defineProps<{ title: string; subtitle?: string }>();
</script>

<template>
  <div class="cg-page-head">
    <span class="cg-page-head__title">{{ title }}</span>
    <span v-if="subtitle" class="cg-page-head__sub">{{ subtitle }}</span>
  </div>
</template>
