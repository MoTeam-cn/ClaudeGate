import { h, type VNodeChild } from "vue";
import { NTag, NTooltip } from "naive-ui";

/**
 * 表格/列表里通用的小工具（照 codex-gateway 的 components/ui/tooltip.ts）：
 * - tip()：给任意 trigger 套一个 tooltip（渲染函数里用）
 * - lines()：多行文本
 * - oneLine()：单行省略容器
 * - tipPanel()：标题 + 标签 + 键值行的结构化内容
 */
export function tip(trigger: () => VNodeChild, content: () => VNodeChild | string, maxWidth = 320) {
  return h(NTooltip, { placement: "top", style: "max-width: " + maxWidth + "px" }, {
    trigger,
    default: () => (typeof content === "string" ? content : content())
  });
}

export function lines(...rows: Array<string | null | undefined>): VNodeChild {
  return h("div", { style: "white-space: pre-line; line-height: 1.6" }, rows.filter(Boolean).join("\n"));
}

/** 单行容器：超长省略，配 tooltip 展示全文 */
export function oneLine(...children: VNodeChild[]) {
  return h("div", { class: "cell-line" }, children);
}

export interface TipTagSpec {
  text: string;
  type?: "default" | "info" | "success" | "warning" | "error";
}

export interface TipRowSpec {
  label?: string;
  value: string;
  strong?: boolean;
  dim?: boolean;
}

export interface TipPanelSpec {
  title?: string;
  tags?: TipTagSpec[];
  rows?: TipRowSpec[];
  note?: string;
}

export function tipPanel(spec: TipPanelSpec): VNodeChild {
  const children: VNodeChild[] = [];
  if (spec.title) children.push(h("div", { class: "tip-title" }, spec.title));
  if (spec.tags?.length) {
    children.push(
      h("div", { class: "tip-tags" },
        spec.tags.map((t, i) =>
          h(NTag, { key: i, size: "tiny", bordered: false, type: t.type ?? "default" }, { default: () => t.text })
        )
      )
    );
  }
  for (const [i, row] of (spec.rows ?? []).entries()) {
    children.push(
      h("div", { key: "r" + i, class: "tip-row" }, [
        row.label ? h("span", { class: "tip-label" }, row.label) : null,
        h("span", {
          class: ["tip-value", row.strong ? "is-strong" : "", row.dim ? "is-dim" : ""].filter(Boolean).join(" ")
        }, row.value)
      ])
    );
  }
  if (spec.note) children.push(h("div", { class: "tip-note" }, spec.note));
  return h("div", { class: "tip-card" }, children);
}
