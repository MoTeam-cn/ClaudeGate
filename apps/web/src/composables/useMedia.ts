import { onMounted, onUnmounted, ref } from "vue";

/**
 * 窄屏判断。用 matchMedia 而不是监听 resize —— 断点变化时才触发，代价小得多。
 * 手机端顶栏要把横排菜单收进抽屉，所以这个值在布局里到处要用。
 */
export function useIsMobile(breakpoint = 720) {
  const query = "(max-width: " + breakpoint + "px)";
  const is = ref(typeof window !== "undefined" ? window.matchMedia(query).matches : false);
  let mql: MediaQueryList | null = null;

  function onChange(e: MediaQueryListEvent | MediaQueryList): void {
    is.value = e.matches;
  }

  onMounted(() => {
    mql = window.matchMedia(query);
    is.value = mql.matches;
    mql.addEventListener("change", onChange);
  });
  onUnmounted(() => mql?.removeEventListener("change", onChange));

  return is;
}
