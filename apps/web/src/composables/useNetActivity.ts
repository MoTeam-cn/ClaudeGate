import { computed, onUnmounted, ref, watch } from "vue";

import { requestState } from "../api/client";

/**
 * 全局网络活动的可视化状态：顶栏那个小圆点/转圈，以及顶部那条亮进度条。
 *
 * 数据源是 client.ts 里的 requestState（唯一的在途计数）。
 * 百分比是**按经过时间推的**，不是真实字节进度 —— JSON 响应拿不到总长度，
 * nprogress 这类库也是这么做的。它表达的是「还没完」，所以停在 90% 附近，
 * 真结束才补到 100，然后淡出。
 */
const progress = ref(0);
const active = ref(false);
let ramp: ReturnType<typeof setInterval> | null = null;
let fade: ReturnType<typeof setTimeout> | null = null;

function stopRamp(): void {
  if (ramp !== null) {
    clearInterval(ramp);
    ramp = null;
  }
}

function onBegin(): void {
  if (fade !== null) {
    clearTimeout(fade);
    fade = null;
  }
  if (active.value) return;
  active.value = true;
  progress.value = 8;
  stopRamp();
  /* 越靠近 90 走得越慢，看起来像在真的推进 */
  ramp = setInterval(() => {
    const left = 90 - progress.value;
    if (left <= 0.5) return;
    progress.value = Math.min(90, progress.value + Math.max(0.4, left * 0.12));
  }, 180);
}

function onEnd(): void {
  if (!active.value) return;
  active.value = false;
  stopRamp();
  progress.value = 100;
  fade = setTimeout(() => {
    progress.value = 0;
  }, 420);
}

watch(
  () => requestState.pending > 0,
  (busy) => {
    if (busy) onBegin();
    else onEnd();
  }
);

/** 手动打一发脉冲（切页这类没有请求的动作也让它亮一下） */
export function netPulse(): void {
  onBegin();
  setTimeout(onEnd, 260);
}

export function useNetActivity() {
  return {
    pending: computed(() => requestState.pending),
    active: computed(() => active.value),
    label: computed(() => requestState.label || "idle"),
    lastMs: computed(() => requestState.lastMs),
    progress
  };
}

/* 组件卸载时不该留下定时器；这是模块级单例，进程退出时才真正清理 */
onUnmounted(() => {
  stopRamp();
  if (fade !== null) clearTimeout(fade);
});
