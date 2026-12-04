<script setup lang="ts">
import { useNetActivity } from "../../composables/useNetActivity";
import { useScrollProgress } from "../../composables/useScrollProgress";

/**
 * 顶部固定进度条，两条叠在一起：
 *   细的那条 = 页面滚动位置（滚一下就知道还剩多少）
 *   亮的那条 = 请求在途进度
 * 都不占布局（position: fixed + pointer-events: none）。
 */
const { percent } = useScrollProgress();
const { progress, active } = useNetActivity();
</script>

<template>
  <div class="progress-top">
    <div class="progress-scroll" :style="{ width: percent + '%' }" />
    <div
      class="progress-net"
      :class="{ 'is-active': active, 'is-done': progress >= 100 }"
      :style="{ width: progress + '%', opacity: progress > 0 ? 1 : 0 }"
    />
  </div>
</template>
