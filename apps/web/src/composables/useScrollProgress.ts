import { onMounted, onUnmounted, ref } from "vue";

/**
 * 页面滚动百分比，给顶部那条细进度条用。
 * 用 rAF 节流：滚动事件一秒能来上百次，直接 setState 会把主线程拖住。
 */
export function useScrollProgress() {
  const percent = ref(0);
  let ticking = false;

  function compute(): void {
    const doc = document.documentElement;
    const total = doc.scrollHeight - doc.clientHeight;
    percent.value = total <= 0 ? 0 : Math.min(100, Math.max(0, (doc.scrollTop / total) * 100));
  }

  function onScroll(): void {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(() => {
      compute();
      ticking = false;
    });
  }

  onMounted(() => {
    compute();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll, { passive: true });
  });
  onUnmounted(() => {
    window.removeEventListener("scroll", onScroll);
    window.removeEventListener("resize", onScroll);
  });

  return { percent };
}
