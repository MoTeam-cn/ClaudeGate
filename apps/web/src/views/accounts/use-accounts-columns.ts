/**
 * 号池表格列定义。列渲染要 h() 一堆组件 + 回调一堆操作，放 SFC 里把 script 撑到 500 行，
 * 拆出来后 index.vue 只剩状态与弹窗编排。
 * 上下文由 index.vue 传入（composables 依赖组件实例，不能在本模块顶层活）。
 */
import { computed, h } from "vue";
import { NButton, NDropdown, NSpace, NTag } from "naive-ui";
import type { DataTableColumns } from "naive-ui";

import CopyField from "@/components/CopyField.vue";
import StatusTag from "@/components/StatusTag.vue";
import UsageBars from "@/components/UsageBars.vue";
import { fmtTime, leftText, remainingText } from "@/utils/format";
import { lines, tip } from "@/utils/tooltip";
import { usageLabel, usagePct } from "@/utils/usage";
import { tableScrollX } from "@/utils/table";
import { planLabel, planTone } from "@/utils/plan";
import type { Account } from "./types";

export interface ColumnsContext {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  t: any;
  now: { value: number };
  isBusy: (k: string) => boolean;
  isMobile: { value: boolean };
  wide: { value: boolean };
  op: (a: Account, action: string, successKey: string) => Promise<void>;
  shareDevice: (a: Account) => Promise<void>;
  toggleStatus: (a: Account) => Promise<void>;
  remove: (a: Account) => void;
  openRename: (a: Account) => void;
  displayStatus: (a: Account) => string;
  countdownOf: (a: Account) => string;
  /* 操作清单的唯一来源：宽屏按钮、窄屏 ⋯ 下拉都从它派生，保证两端一致 */
  actionsOf: (a: Account) => ActionItem[];
  onMore: (a: Account, key: string) => void;
  openRelogin: (a: Account) => void;
  openDetail: (a: Account) => void;
}

/** 一条可执行的操作；primary 的会在宽屏直接露成按钮 */
export interface ActionItem {
  key: string;
  label: string;
  primary?: boolean;
  disabled?: boolean;
  danger?: boolean;
  /** 进行中的 busy key（对应 isBusy 的参数） */
  busyKey?: string;
  divider?: boolean;
}

export function buildAccountsColumns(ctx: ColumnsContext) {
  const { t, now, isBusy, wide, isMobile, displayStatus, countdownOf,
    actionsOf, onMore, openDetail } = ctx;
const allColumns = computed<DataTableColumns<Account>>(() => [
  {
    title: t("accounts.colAccount"),
    key: "label",
    /* 固定居左：横滑看用量 / 指纹时，账号名得一直在（fixed 列必须有明确 width） */
    width: 240,
    fixed: "left" as const,
    render: (a) => {
      /* 标签和名字之间的间距由 cell-line 的 gap 控制，这里压到 4px —— 6px 看着像断开 */
      const cell = h("div", { style: "min-width:0" }, [
        h("div", { class: "cell-line", style: "gap:4px" }, [
          h(NTag, { size: "tiny", bordered: false, type: a.kind === "oauth" ? "info" : "default" }, {
            default: () => (a.kind === "oauth" ? t("accounts.kindOauth") : t("accounts.kindKey"))
          }),
          /* 订阅档位：Pro / Max / Ultra —— 一眼看出这个号的额度池有多大 */
          a.kind === "oauth" && planLabel(a.plan ?? a.usage?.subscriptionType)
            ? h(NTag, {
                size: "tiny",
                bordered: false,
                type: planTone(a.plan ?? a.usage?.subscriptionType)
              }, { default: () => planLabel(a.plan ?? a.usage?.subscriptionType) })
            : null,
          h("span", { style: "font-weight:500;overflow:hidden;text-overflow:ellipsis" }, a.label)
        ]),
        h("div", { class: "cell-sub" }, a.email ?? a.apiKeyPreview ?? "—")
      ]);
      /* 列表里只放得一行的信息，完整内容进 tooltip */
      return tip(() => cell, () =>
        lines(
          a.label,
          "id：" + a.id,
          a.email ? t("accounts.email") + "：" + a.email : null,
          t("accounts.colCredential") + "：" +
            (a.kind !== "oauth"
              ? "API Key"
              : a.hasRefreshToken
                ? t("accounts.renewIn", { v: remainingText(t, a.expiresAt, now.value) })
                : t("accounts.expiresIn", { v: remainingText(t, a.expiresAt, now.value) })),
          (a.plan ?? a.usage?.subscriptionType)
            ? t("accounts.plan") + "：" + planLabel(a.plan ?? a.usage?.subscriptionType)
            : null,
          t("accounts.colDevice") + "：" + (a.deviceId ?? t("accounts.devicePending")),
          t("accounts.colRequests") + "：" + a.requestCount + (a.errorCount ? " · err " + a.errorCount : ""),
          a.lastError ? t("requestLogs.tipError") + "：" + a.lastError : null
        ));
    }
  },
  {
    title: t("accounts.colStatus"),
    key: "status",
    width: 130,
    render: (a) => {
      const tag = h(StatusTag, { status: displayStatus(a), countdown: countdownOf(a) });
      /* 错误原文可能有几十行（还带 JSON），摊在单元格里会把行高顶穿 —— 一律进 tooltip */
      const detail = (a.lastError ?? "").trim();
      if (!detail) return tag;
      return tip(() => tag, () => lines(
        t("accounts.status" + displayStatus(a).charAt(0).toUpperCase() + displayStatus(a).slice(1)) +
          (countdownOf(a) ? " · " + t("accounts.resetsAt") + " " + countdownOf(a) : ""),
        t("requestLogs.tipError") + "：" + detail
      ), 460);
    }
  },
  {
    title: t("accounts.colUsage"),
    key: "usage",
    minWidth: 190,
    render: (a) => {
      /* 不给 max：上游给了几个窗口就显示几个，藏起来的那几个恰恰最需要看 */
      const bars = h(UsageBars, { windows: a.usage?.windows ?? {} });
      const wins = Object.entries(a.usage?.windows ?? {});
      if (!wins.length) return bars;
      /* tooltip 里把每个窗口的重置时刻写全（年月日 + 时分秒）并带上「还剩多久」，
         7 天窗口只看 23:49:59 这种时刻根本不知道是哪天 */
      return tip(() => bars, () =>
        lines(
          t("accounts.colUsage"),
          ...wins.map(([k, w]: [string, any]) =>
            usageLabel(k, w, t) + "：" + usagePct(w) + "%" +
            (w.resetsAt
              ? " · " + t("accounts.resetsAt") + " " + fmtTime(w.resetsAt * 1000) +
                "（" + leftText(t, w.resetsAt) + "）"
              : " · " + t("accounts.resetUnknown"))
          )
        ), 420);
    }
  },
  {
    title: t("accounts.colRequests"),
    key: "requestCount",
    /* 96 装不下英文表头 Requests，会折成两行 */
    width: 112,
    align: "right",
    sorter: (x, y) => x.requestCount - y.requestCount,
    render: (a) => h("div", { style: "text-align:right" }, [
      h("div", { class: "num" }, String(a.requestCount)),
      a.errorCount > 0
        ? h("div", { class: "cell-sub" }, h("span", { style: "color:#e88080" }, "err " + a.errorCount))
        : null
    ])
  },
  {
    title: t("accounts.colCredential"),
    key: "expiresAt",
    /* 186 会把「auto-renew renewed …」截成半截词 */
    width: 214,
    render: (a) => {
      if (a.kind !== "oauth") return h("div", { class: "cell-sub" }, "API Key");
      const left = remainingText(t, a.expiresAt, now.value);
      /* 有 refresh_token 的号后端会自动续期 —— 写「N 小时后到期」纯属吓唬人 */
      if (a.hasRefreshToken) {
        return h("div", { class: "cell-line", style: "gap:5px" }, [
          h(NTag, { size: "tiny", bordered: false, type: "success" }, { default: () => t("accounts.autoRenew") }),
          h("span", { class: "cell-sub" }, t("accounts.renewIn", { v: left }))
        ]);
      }
      return h("div", { class: "cell-sub" }, t("accounts.expiresIn", { v: left }));
    }
  },
  {
    /* 指纹面最关键的一项：同一个号必须永远是同一台「设备」。
       没生成过就明写待生成，别用空字符串让人以为是后端没实现 */
    title: t("accounts.colDevice"),
    key: "deviceId",
    width: 168,
    render: (a) => {
      if (!a.deviceId) {
        return tip(
          () => h("span", { class: "cell-sub" }, t("accounts.devicePending")),
          () => lines(t("accounts.deviceHint"))
        );
      }
      const cell = a.deviceIdShared
        ? h("div", { class: "cell-line", style: "gap:4px" }, [
            h("span", { class: "mono dim" }, a.deviceId!.slice(0, 8) + "…"),
            h(NTag, { size: "tiny", bordered: false, type: "warning" }, { default: () => t("accounts.deviceShared") })
          ])
        : h("span", { class: "mono dim" }, a.deviceId!.slice(0, 8) + "…");
      return tip(
        () => cell,
        () => lines(
          a.deviceId,
          a.accountUuid ? t("accounts.accountUuid") + "：" + a.accountUuid : null,
          a.deviceIdShared ? t("accounts.deviceSharedHint") : t("accounts.deviceHint")
        ),
        420
      );
    }
  },
  {
    title: t("accounts.colActions"),
    key: "act",
    /* 固定居右：横滑时操作按钮永远在眼前，不用划到最右 */
    width: 520,
    align: "right",
    fixed: "right" as const,
    render: (a) => {
      const items = actionsOf(a);
      const btn = (it: ActionItem) =>
        h(NButton, {
          size: "tiny",
          quaternary: it.key !== "remove",
          type: it.danger ? "error" : "default",
          ghost: it.danger,
          disabled: it.disabled,
          loading: it.busyKey ? isBusy(it.busyKey) : false,
          onClick: () => onMore(a, it.key)
        }, { default: () => it.label });
      const toOption = (it: ActionItem) =>
        it.divider ? { type: "divider" as const, key: it.key } : { label: it.label, key: it.key, disabled: it.disabled };

      /*
       * 手机上以前挂的是另一份 moreOptions 清单，里面**没有「详情」和「查用量」** ——
       * 于是手机看到的是另一个版本的操作栏，最关键的两个操作直接消失。
       * 现在两端都从 actionsOf() 派生：宽屏把 primary 铺成按钮、其余进 ⋯；
       * 手机全部收进 ⋯，条目、顺序、禁用条件与电脑端完全一致。
       */
      if (isMobile.value) {
        return h(NDropdown, {
          trigger: "click",
          options: items.map(toOption),
          onSelect: (k: string) => onMore(a, k)
        }, {
          default: () => h(NButton, { size: "tiny", quaternary: true, circle: true }, { default: () => "\u22ef" })
        });
      }
      const primaryBtns = items.filter((it) => it.primary).map(btn);
      if (wide.value) {
        return h(NSpace, { size: 4, wrap: false, justify: "end" }, {
          default: () => [...primaryBtns, ...items.filter((it) => !it.primary && !it.divider).map(btn)]
        });
      }
      return h(NSpace, { size: 4, wrap: false, justify: "end" }, {
        default: () => [
          ...primaryBtns,
          h(NDropdown, {
            trigger: "click",
            options: items.filter((it) => !it.primary).map(toOption),
            onSelect: (k: string) => onMore(a, k)
          }, {
            /** default 才是触发器插槽；写成 trigger 会渲染成空白 */
            default: () => h(NButton, { size: "tiny", quaternary: true, circle: true }, { default: () => "\u22ef" })
          })
        ]
      });
    }
  }
]);

/**
 * 窄屏保留**全部列**，靠表格自己的横向滚动去看后面的用量 / 凭证 / 指纹。
 *
 * 上一版把这几列藏了 —— 结果数据在手边却看不见，等于把功能删了。
 * 这里只把最右边的操作列压窄（手机上它本来就是一个 ⋯ 下拉）。
 */
const columns = computed<DataTableColumns<Account>>(() => {
  if (!isMobile.value) return allColumns.value;
  const last = allColumns.value.length - 1;
  return allColumns.value.map((c, i) => {
    /* 两侧固定列要窄：左边 170 + 右边 52 = 222，中间还留得下 120 给滑动的列 */
    if (i === 0) return { ...c, width: 146 };
    /* 104 才容得下 Available / Exhausted 这种状态标签，窄一点就被截成 Availabl */
    if (i === 1) return { ...c, width: 104 };
    /* 操作列表头 52px 放不下「Actions」—— 手机上留空，只有一个 ⋯ 按钮 */
    if (i === last) return { ...c, width: 52, title: "", align: "right" as const };
    return c;
  });
});

/* scroll-x 按真实列宽算，写死数字到后面加列就滑不到最右。
   必须保留 720 的下限：n-data-table 靠 scroll-x 建内部滚动容器，
   设小了就变成「内容比容器宽但滚不动」，后面的列等于被吃掉。 */
const scrollX = computed(() => tableScrollX(columns.value as any));
  return { allColumns, columns, scrollX };
}
