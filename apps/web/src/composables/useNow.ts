import { onBeforeUnmount, onMounted, ref } from "vue";
import type { Ref } from "vue";

/**
 * 每秒跳一次的当前时间。
 * 号池页要显示「冷却还剩 03:12」「21 小时后过期」这种倒计时，
 * 以前是把 setInterval 塞在每个页面里，还得自己清。
 */
export function useNow(): Ref<number> {
  const now = ref(Date.now());
  let timer: ReturnType<typeof setInterval> | null = null;

  onMounted(() => {
    timer = setInterval(() => {
      now.value = Date.now();
    }, 1000);
  });

  onBeforeUnmount(() => {
    if (timer) clearInterval(timer);
  });

  return now;
}
