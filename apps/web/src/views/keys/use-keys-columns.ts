/**
 * API Key 表格列定义。渲染与操作回调都经上下文传入（composables 依赖实例）。
 */
import { computed, h } from "vue";
import { NButton, NDropdown, NSpace, NSwitch, NTag } from "naive-ui";
import type { DataTableColumns } from "naive-ui";

import CopyField from "@/components/CopyField.vue";
import StatusTag from "@/components/StatusTag.vue";
import { fmtTime } from "@/utils/format";
import { tip } from "@/utils/tooltip";
import type { KeyRecord } from "./types";

export interface KeysColumnsContext {
  t: any;
  isBusy: (k: string) => boolean;
  resetSecret: (k: KeyRecord) => Promise<void>;
  toggle: (k: KeyRecord) => Promise<void>;
  remove: (k: KeyRecord) => void;
  quotaText: (k: KeyRecord) => string;
  isMobile: { value: boolean };
  openEdit: (k: KeyRecord) => void;
}

export function buildKeysColumns(ctx: KeysColumnsContext) {
  const { t, isBusy, resetSecret, toggle, remove, quotaText, isMobile, openEdit } = ctx;
  const columns = computed<DataTableColumns<KeyRecord>>(() => [

  {
    title: t("keys.colName"),
    key: "name",
    /* 固定居左：横滑看配额 / 启停时，名字得留在视野里（fixed 列必须有 width）。
       手机上两侧固定列共占 192px，剩下才是可滑动的列 */
    width: 140,
    fixed: "left" as const,
    render: (k) => h("div", { class: "cell-line" }, [
      h("span", { style: "font-weight:500" }, k.name),
      h(NTag, { size: "tiny", bordered: false, type: k.fingerprintMode === "passthrough" ? "default" : "info" }, {
        default: () => (k.fingerprintMode === "passthrough" ? t("keys.fingerprintPassthrough") : t("keys.fingerprintClaudeCode"))
      })
    ])
  },
  {
    title: t("keys.colPrefix"),
    key: "keyPrefix",
    minWidth: 200,
    render: (k) => h("span", { class: "mono dim" }, k.keyPrefix)
  },
  {
    title: t("keys.colToday"),
    key: "usageToday",
    width: 150,
    /* align 必须给：只给内容 text-align 的话表头仍然靠左，看着就是错位的 */
    align: "right",
    render: (k) => h("div", { style: "text-align:right" }, [
      h("div", { class: "num" }, String(k.usageToday.requests) + " req"),
      h("div", { class: "cell-sub" }, String(k.usageToday.tokens) + " tok")
    ])
  },
  {
    title: t("keys.colQuota"),
    key: "quota",
    minWidth: 160,
    align: "right",
    render: (k) => h("div", { class: "cell-sub", style: "text-align:right" }, quotaText(k))
  },
  {
    title: t("keys.colEnabled"),
    key: "enabled",
    width: 78,
    render: (k) => h(NSwitch, {
      value: k.enabled,
      size: "small",
      loading: isBusy("toggle:" + k.id),
      onUpdateValue: () => void toggle(k)
    })
  },
  {
    /*
     * 操作列固定居右。
     *
     * 之前这里是「64px 宽的 ⋯ 下拉」，用了 trigger 插槽 —— 那是 NTooltip / NPopover 的写法，
     * NDropdown 的触发器是 default 插槽，写错就渲染成空白，用户看到的就是「操作列没了」。
     * 现在：宽屏直接摆按钮，手机只留一个 ⋯（default 插槽）。
     */
    key: "act",
    width: isMobile.value ? 52 : 216,
    title: isMobile.value ? "" : t("keys.colActions"),
    align: "right",
    fixed: "right" as const,
    render: (k) => {
      if (isMobile.value) {
        return h(NDropdown, {
          trigger: "click",
          options: [
            { label: t("common.edit"), key: "edit" },
            { label: t("keys.resetSecret"), key: "reset" },
            { label: t("common.delete"), key: "del" }
          ],
          onSelect: (act: string) => {
            if (act === "edit") openEdit(k);
            else if (act === "reset") void resetSecret(k);
            else remove(k);
          }
        }, { default: () => h(NButton, { size: "tiny", quaternary: true, circle: true }, { default: () => "\u22ef" }) });
      }
      return h(NSpace, { size: 4, wrap: false, justify: "end" }, {
      default: () => [
        h(NButton, { size: "tiny", quaternary: true, onClick: () => openEdit(k) },
          { default: () => t("common.edit") }),
        h(NButton, {
          size: "tiny",
          quaternary: true,
          loading: isBusy("reset:" + k.id),
          onClick: () => void resetSecret(k)
        }, { default: () => t("keys.resetSecret") }),
        h(NButton, {
          size: "tiny",
          type: "error",
          ghost: true,
          loading: isBusy("del:" + k.id),
          onClick: () => remove(k)
        }, { default: () => t("common.delete") })
      ]
      });
    }
  }

  ]);
  /*
   * 手机端只留四列：名称、今日用量、配额、开关 + 操作。
   *
   * 以前手机上是「全部列 + 横滑」，860px 的 scroll-x 在 380px 的屏幕上意味着
   * 要横着拖三屏才看得到操作按钮 —— 等于没有。指纹模式、创建时间这些
   * 进「编辑」弹窗看就行，不该占手机屏幕。
   */
  const MOBILE_KEYS = ["name", "usageToday", "enabled", "act"];
  const mobileColumns = computed(() => {
    if (!isMobile.value) return columns.value;
    return columns.value.filter((c) => MOBILE_KEYS.includes(String((c as { key?: string }).key ?? "")));
  });

  return { columns: mobileColumns };
}
