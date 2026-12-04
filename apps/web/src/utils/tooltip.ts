import { h, type VNodeChild } from "vue";
import { NTooltip } from "naive-ui";

/**
 * 表格里通用的小工具。
 *
 * 只用「多行文本」这一种形态：标签和值写在同一行（`错误：xxx`），
 * 天然不存在对齐问题。之前试过键值分两列的结构化面板，标签一长就全歪 ——
 * 而 tooltip 里本来也不需要那种排版。
 */
export function tip(trigger: () => VNodeChild, content: () => VNodeChild | string, maxWidth = 360) {
  return h(NTooltip, { placement: "top", style: "max-width: " + maxWidth + "px" }, {
    trigger,
    default: () => (typeof content === "string" ? content : content())
  });
}

/** 多行文本：传进来的每一行都会单独显示，空值自动跳过 */
export function lines(...rows: Array<string | null | undefined | false>): VNodeChild {
  return h("div", {
    /* pre-line 保留换行；break-word 让 JSON 那种没有空格的长串也能折行，不然会撑出屏幕 */
    style: "white-space: pre-line; word-break: break-word; line-height: 1.65; font-size: 12px"
  }, rows.filter(Boolean).join("\n"));
}

/** 单行容器：超长省略，配 tooltip 展示全文 */
export function oneLine(...children: VNodeChild[]) {
  return h("div", { class: "cell-line" }, children);
}
