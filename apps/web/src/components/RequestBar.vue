<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from "vue";
import { NProgress } from "naive-ui";

/**
 * 页面级请求进度条。
 *
 * 注意：百分比是**按经过时间推的**，不是真实字节进度 —— HTTP JSON 响应拿不到
 * 总长度，nprogress 这类库也是这么做的。用它表达的是「还没完」而不是「完成了多少」，
 * 所以永远停在 90% 附近，真结束时才补到 100。
 *
 * 渲染交给 naive-ui 的 n-progress，不自写 CSS。
 */
const props = defineProps<{ active: boolean; error?: boolean; delay?: number }>();

const visible = ref(false);
const pct = ref(0);
let timer: ReturnType<typeof setInterval> | null = null;
let hideTimer: ReturnType<typeof setTimeout> | null = null;
let startTimer: ReturnType<typeof setTimeout> | null = null;

function stopTimer(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}

function ramp(): void {
  stopTimer();
  timer = setInterval(() => {
    /* 越接近 90 走得越慢，看起来才像在干活 */
    pct.value = Math.min(90, pct.value + Math.max(0.5, (90 - pct.value) * 0.08));
  }, 120);
}

watch(
  () => props.active,
  (on) => {
    if (hideTimer) {
      clearTimeout(hideTimer);
      hideTimer = null;
    }
    if (startTimer) {
      clearTimeout(startTimer);
      startTimer = null;
    }

    if (on) {
      /* 小延迟再出现：很快返回的请求不要闪一下进度条 */
      startTimer = setTimeout(() => {
        visible.value = true;
        pct.value = 8;
        ramp();
      }, props.delay ?? 150);
      return;
    }

    stopTimer();
    if (!visible.value) return;
    pct.value = 100;
    hideTimer = setTimeout(() => {
      visible.value = false;
      pct.value = 0;
    }, 260);
  },
  { immediate: true }
);

onBeforeUnmount(() => {
  stopTimer();
  if (hideTimer) clearTimeout(hideTimer);
  if (startTimer) clearTimeout(startTimer);
});
</script>

<template>
  <div v-show="visible" style="margin: -8px 0 8px;">
    <n-progress
      type="line"
      :percentage="Math.round(pct)"
      :show-indicator="false"
      :height="2"
      :processing="active"
      :status="error ? 'error' : 'default'"
    />
  </div>
</template>
