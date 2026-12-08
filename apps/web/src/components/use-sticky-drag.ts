import { nextTick, onBeforeUnmount, ref, watch, type Ref } from "vue";

import { curve, dragPath, hitAccount, rel, type Pt } from "./sticky-geo";

/**
 * 调度板的拖拽状态机。
 *
 * 从组件里抽出来是因为这三件事凑在一起：DOM 实测坐标、window 级指针监听、
 * 以及「松手时命中哪个账号」的判定。放在 SFC 里会把模板和命令式代码混成一团。
 */
export interface DragEntryLike {
  sessionKey: string;
  accountId: string | null;
  pinned: boolean;
}

export function useStickyDrag(entries: Ref<DragEntryLike[]>) {
  const box = ref<HTMLElement | null>(null);
  const sessionEls = ref<Record<string, HTMLElement | null>>({});
  const accountEls = ref<Record<string, HTMLElement | null>>({});
  const paths = ref<Array<{ key: string; d: string; pinned: boolean }>>([]);
  const dragFrom = ref<{ key: string; at: Pt } | null>(null);
  const dragTo = ref<Pt | null>(null);

  async function redraw(): Promise<void> {
    await nextTick();
    const root = box.value;
    if (!root) return;
    const r = root.getBoundingClientRect();
    const out: Array<{ key: string; d: string; pinned: boolean }> = [];
    for (const e of entries.value) {
      const s = sessionEls.value[e.sessionKey];
      const a = e.accountId ? accountEls.value[e.accountId] : null;
      if (!s || !a) continue;
      out.push({ key: e.sessionKey, d: curve(rel(s, r), rel(a, r)), pinned: e.pinned });
    }
    paths.value = out;
  }

  /* 只登记元素，不在这里触发重绘 —— ref 回调每次渲染都跑，会形成渲染死循环 */
  function setSessionEl(key: string, el: unknown): void {
    const row = (el as HTMLElement) ?? null;
    sessionEls.value[key] = row ? (row.querySelector(".sticky-dot") as HTMLElement) ?? row : null;
  }
  function setAccountEl(id: string, el: unknown): void {
    accountEls.value[id] = (el as HTMLElement) ?? null;
  }

  function onDrag(ev: PointerEvent): void {
    const root = box.value;
    if (!root || !dragFrom.value) return;
    const r = root.getBoundingClientRect();
    dragTo.value = { x: ev.clientX - r.left, y: ev.clientY - r.top };
  }

  function finishDrag(ev: PointerEvent): string | null {
    window.removeEventListener("pointermove", onDrag);
    dragFrom.value = null;
    dragTo.value = null;
    return hitAccount(ev.clientX, ev.clientY);
  }

  function startDrag(key: string, ev: PointerEvent): void {
    const root = box.value;
    const el = sessionEls.value[key];
    if (!root || !el) return;
    const r = root.getBoundingClientRect();
    dragFrom.value = { key, at: rel(el, r) };
    dragTo.value = { x: ev.clientX - r.left, y: ev.clientY - r.top };
    /* 抓住指针，拖出元素外也能收到移动事件；抓不住无所谓，window 上照样有监听 */
    try {
      (ev.target as HTMLElement).setPointerCapture?.(ev.pointerId);
    } catch {
      /* 合成事件没有真实指针，忽略 */
    }
    window.addEventListener("pointermove", onDrag, { passive: true });
  }

  let ro: ResizeObserver | null = null;
  function mount(el: HTMLElement | null): void {
    box.value = el;
    if (!el) return;
    ro = new ResizeObserver(() => void redraw());
    ro.observe(el);
    window.addEventListener("resize", redraw);
    void redraw();
  }

  onBeforeUnmount(() => {
    ro?.disconnect();
    window.removeEventListener("resize", redraw);
    window.removeEventListener("pointermove", onDrag);
  });

  watch([entries, sessionEls, accountEls], () => void redraw(), { deep: true });

  return { box, paths, dragFrom, dragTo, dragPath, redraw, setSessionEl, setAccountEl, startDrag, finishDrag, mount };
}
