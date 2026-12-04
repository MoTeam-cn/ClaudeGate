import { computed, onMounted, onUnmounted, ref } from "vue";

/**
 * 表格内高。
 *
 * 日志类页面不能让它自己长 —— 一张表几百行，会把整个文档撑得老长，
 * 顶栏吸顶、底部分页都跟着被推走。这里按视口算一个固定高度，让表格自己滚。
 *
 * offset 是「表格以外」占掉的高度：顶栏 + 筛选卡 + 卡片头 + 分页 + 底部留白。
 */
export function useTableHeight(offset = 360, min = 240) {
  const vh = ref(typeof window === "undefined" ? 900 : window.innerHeight);

  function onResize(): void {
    vh.value = window.innerHeight;
  }
  onMounted(() => window.addEventListener("resize", onResize));
  onUnmounted(() => window.removeEventListener("resize", onResize));

  return computed(() => Math.max(min, vh.value - offset));
}
