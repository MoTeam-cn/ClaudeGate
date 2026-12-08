/**
 * 调度板的连线几何。
 *
 * 单独一层是因为「算路径」和「画界面」是两件事：曲线控制点、命中检测、
 * 手柄落点这些纯计算放进 SFC 会把模板和数学混在一起，改一个都要翻半天。
 */
export interface Pt {
  x: number;
  y: number;
}

/** 从会话行右侧 → 账号卡左侧的贝塞尔曲线；拉得越远弧度越大，但不超过一个合理上限 */
export function curve(a: Pt, b: Pt): string {
  const dx = Math.max(36, Math.min(160, Math.abs(b.x - a.x) * 0.45));
  return "M " + a.x + " " + a.y + " C " + (a.x + dx) + " " + a.y + ", " + (b.x - dx) + " " + b.y + ", " + b.x + " " + b.y;
}

/** 相对某个容器的坐标 */
export function rel(el: Element, box: DOMRect): Pt {
  const r = el.getBoundingClientRect();
  return { x: r.left - box.left, y: r.top - box.top + r.height / 2 };
}

/** 落点命中的账号 id（拖动结束时用） */
export function hitAccount(x: number, y: number): string | null {
  const el = document.elementFromPoint(x, y);
  const card = el?.closest?.("[data-sticky-acct]");
  return card ? (card as HTMLElement).dataset.stickyAcct ?? null : null;
}

/** 拖动中的虚线：从手柄跟到鼠标 */
export function dragPath(from: Pt, to: Pt): string {
  const mid = (from.x + to.x) / 2;
  return "M " + from.x + " " + from.y + " C " + mid + " " + from.y + ", " + mid + " " + to.y + ", " + to.x + " " + to.y;
}
