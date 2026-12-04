<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from "vue";
import { useRouter } from "vue-router";
import { useLoadingBar } from "naive-ui";

import { requestState } from "../api/client";

/**
 * 顶部加载进度条。
 *
 * 用 naive-ui 的 useLoadingBar（n-loading-bar-provider）而不是自己画一条：
 * 它已经处理了「进度条只进不退、跑完再收」这些细节。
 *
 * 两个来源合并成一条：
 *   · 路由切换（切页面）
 *   · 在途 HTTP 请求（requestState.pending）
 * 任一在跑就转，都结束了才收。出错时走 error()，条会变红。
 */
const bar = useLoadingBar();
const router = useRouter();

const navigating = ref(false);
let running = false;
/* errorSeq 是单调计数，记下上次看到的值就知道这一轮里有没有出过错 */
let lastErrorSeq = requestState.errorSeq;

function sync(): void {
  const want = navigating.value || requestState.pending > 0;
  if (want && !running) {
    running = true;
    bar.start();
    return;
  }
  if (!want && running) {
    running = false;
    const sawError = requestState.errorSeq !== lastErrorSeq;
    lastErrorSeq = requestState.errorSeq;
    if (sawError) bar.error();
    else bar.finish();
  }
}

watch(() => requestState.pending, sync);

const offBefore = router.beforeEach(() => {
  navigating.value = true;
  sync();
  return true;
});
const offAfter = router.afterEach(() => {
  navigating.value = false;
  sync();
});
const offError = router.onError(() => {
  navigating.value = false;
  running = false;
  bar.error();
});

onBeforeUnmount(() => {
  offBefore();
  offAfter();
  offError();
});
</script>

<template>
  <!-- 逻辑组件，不渲染东西 -->
  <span style="display: none;" />
</template>
