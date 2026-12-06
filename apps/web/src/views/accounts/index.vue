<script setup lang="ts">
const addShow = ref(false);
const batchShow = ref(false);
const reloginShow = ref(false);
/** 要重新授权的目标号；ReloginModal 打开时读取 */
const reloginTarget = ref<{ id: string; label: string; kind: "oauth" | "apikey" } | null>(null);
import { computed, h, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import {
  NAlert, NButton, NCard, NDataTable, NDropdown, NForm,
  NFormItem, NInput, NModal, NRadioButton, NRadioGroup, NSpace, NSpin, NTabPane, NTabs, NTag
} from "naive-ui";
import type { DataTableColumns } from "naive-ui";

import StatusTag from "@/components/StatusTag.vue";
import UsageBars from "@/components/UsageBars.vue";
import CopyField from "@/components/CopyField.vue";
import { useAction, useAsync } from "@/composables/useAsync";
import { useElementWidth } from "@/composables/useElementWidth";
import { useIsMobile } from "@/composables/useMedia";
import { useNow } from "@/composables/useNow";
import { tableScrollX } from "@/utils/table";
import { dialogBox, toast } from "@/ui";
import { fmtTime, leftText, remainingText } from "@/utils/format";
import { lines, tip } from "@/utils/tooltip";
import { usageLabel, usagePct } from "@/utils/usage";
import { get, post, patch, del } from "@/api/client";
import { extractOAuth } from "./logic";
import type { Account } from "./types";
import RenameAccountModal from "./parts/RenameAccountModal.vue";
import AddAccountModal from "./parts/AddAccountModal.vue";
import BatchImportModal from "./parts/BatchImportModal.vue";
import ReloginModal from "./parts/ReloginModal.vue";
import { useTemplateRef } from "vue";

interface UsageWindow {
  utilization: number | null;
  resetsAt: number | null;
  scopeLabel?: string;
}



/**
 * 号池。
 *
 * 一屏看三件事：这个号还能不能用（状态 + 倒计时）、额度还剩多少（两条窗口进度条）、
 * 出过什么错。操作全部收进行尾的「⋯」—— 六个按钮并排会把表格挤成一团。
 */
const { t } = useI18n();
const dialog = dialogBox.api;
const now = useNow();

const { data, loading, error, run } = useAsync(() => get<Account[]>("/accounts"));
const load = (silent = false): Promise<unknown> => run({ silent });
const { isBusy, exec } = useAction();

const rows = computed(() => data.value ?? []);

/* ---------- 单账号操作 ---------- */
/** loading 键是 <动作>:<账号 id>：每个账号各转各的圈，同时点三个「查用量」互不影响 */
async function op(a: Account, action: string, successKey: string): Promise<void> {
  const r = await exec(action + ":" + a.id, () => post("/accounts/" + a.id + "/" + action), { success: successKey });
  if (r.ok) await load(true);
}

function remove(a: Account): void {
  dialog.warning({
    title: t("accounts.remove"),
    content: t("accounts.removeConfirm", { name: a.label }),
    positiveText: t("common.delete"),
    negativeText: t("common.cancel"),
    onPositiveClick: async () => {
      const r = await exec("del:" + a.id, () => del("/accounts/" + a.id), { success: "common.deleted" });
      if (r.ok) await load(true);
    }
  });
}

const rename = ref({ show: false, id: "", value: "" , target: null as { id: string; label: string } | null });

function openRename(a: Account): void {
  rename.value = { show: true, id: a.id, value: a.label, target: { id: a.id, label: a.label } };
}


/* ---------- 批量 ---------- */
async function bulk(kind: "usage" | "token"): Promise<void> {
  const r = await exec("bulk-" + kind, () => post("/accounts/" + kind, { all: true }));
  if (!r.ok) return;
  await load(true);
  /* 刷完凭证顺手把巡检状态取回来，告诉用户这一轮到底成了几个 */
  if (kind === "token") {
    const st = await get<TokenState>("/accounts/token-state");
    toast.info(t("accounts.tokenRound", { ok: st.lastRefreshed ?? 0, bad: st.lastFailed ?? 0 }));
  }
}

/* ---------- 导出 / 批量导入 ---------- */
interface TokenState { lastRefreshed?: number; lastFailed?: number; lastScanned?: number }

async function exportAccounts(): Promise<void> {
  const r = await exec("export", () => get<unknown>("/accounts/export"));
  if (!r.ok || !r.value) return;
  /* 导出内容不含任何凭据原文（core 只回 id/label/kind/status/email/scope/expiresAt 与两个布尔） */
  const blob = new Blob([JSON.stringify(r.value, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "claudegate-accounts-" + new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-") + ".json";
  a.click();
  URL.revokeObjectURL(url);
}

interface BatchResult { created: number; failed: number; errors: string[] }



/* ---------- 添加（抽屉，比弹窗更适合分步） ---------- */




/* ---------- 重新授权 ---------- */



/* ---------- 展示转换 ---------- */

/**
 * 展示用状态。
 * 后端的 AccountStatus 只有 active / disabled / error / exhausted ——
 * 「冷却中」是 active 加上一个还没到期的 cooldownUntil。不翻一下，
 * 界面上会把正在冷却的号显示成「可用」。
 */
function displayStatus(a: Account): string {
  if (a.status === "active" && a.cooldownUntil && a.cooldownUntil * 1000 > now.value) return "cooling";
  return a.status;
}

/**
 * 还要等多久。
 *
 * 用 remainingText 而不是 countdown(mm:ss)：额度耗尽的封印可能是好几天，
 * 显示成「4255:00」谁也读不出来，人要看的是「2 天 22 小时」。
 */
function countdownOf(a: Account): string {
  const until = a.cooldownUntil ?? (a.status === "exhausted" ? a.exhaustedUntil : null);
  if (!until || until * 1000 <= now.value) return "";
  void now.value; // 依赖 now 让它每分钟重算
  return remainingText(t, until, now.value);
}

/**
 * 停用 / 启用一个号。
 * 停用走的是 account.update 的 status 字段：status !== "active" 的号调度器一律不挑
 * （见 pool/scheduler.ts 的 healthy()），所以停用等于把它踢出号池，但配置、指纹、
 * 用量记录全部保留，随时能启用回来。
 */
async function toggleStatus(a: Account): Promise<void> {
  const next = a.status === "disabled" ? "active" : "disabled";
  const r = await exec("status:" + a.id, () => patch("/accounts/" + a.id, { status: next }), {
    success: next === "disabled" ? "accounts.disabledDone" : "accounts.enabledDone"
  });
  if (r.ok) await load(true);
}

/**
 * 把某个号已经在用的 device_id 定为「全池共用」的那一个。
 *
 * 为什么需要手动指定：从「按号分配」切到「共用」时，如果网关自己生成一个新的，
 * 所有号会同时换设备 —— 上游看到的是「这批号集体换了机器」。沿用一个老号的指纹才平滑。
 */
async function shareDevice(a: Account): Promise<void> {
  const r = await exec("share:" + a.id, () => post("/accounts/" + a.id + "/device-share"), { success: "accounts.shareDone" });
  if (r.ok) await load(true);
}

function moreOptions(a: Account) {
  return [
    { label: t("accounts.shareDevice"), key: "share", disabled: !a.deviceId },
    { label: t("accounts.token"), key: "token", disabled: !a.hasRefreshToken },
    { label: t("accounts.relogin"), key: "relogin", disabled: a.kind !== "oauth" },
    { type: "divider", key: "d1" },
    { label: t("accounts.revive"), key: "revive" },
    {
      label: a.status === "disabled" ? t("accounts.enable") : t("accounts.disable"),
      key: "status"
    },
    { label: t("accounts.reset"), key: "reset" },
    { label: t("accounts.rename"), key: "rename" },
    { type: "divider", key: "d2" },
    { label: t("accounts.remove"), key: "remove" }
  ];
}

function onMore(a: Account, key: string): void {
  if (key === "share") void shareDevice(a);
  else if (key === "token") void op(a, "token", "accounts.tokenDone");
  else if (key === "relogin") {
    reloginTarget.value = a;
    reloginShow.value = true;
  } else if (key === "revive") void op(a, "revive", "accounts.reviveDone");
  else if (key === "status") void toggleStatus(a);
  else if (key === "reset") void op(a, "reset", "accounts.resetDone");
  else if (key === "rename") openRename(a);
  else if (key === "remove") void remove(a);
}

/* ---------- 表格 ---------- */
/* 表格容器宽度：>=1080 时操作列全平铺，窄屏才收进「⋯」（照 codex 的做法） */
const tableWrap = ref<HTMLElement | null>(null);
const { width: wrapWidth } = useElementWidth(tableWrap);
const wide = computed(() => wrapWidth.value >= 1080);
const isMobile = useIsMobile();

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
            usageLabel(k, w) + "：" + usagePct(w) + "%" +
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
      const primary = [
        h(NButton, {
          size: "tiny",
          loading: isBusy("usage:" + a.id),
          onClick: () => void op(a, "usage", "accounts.usageDone")
        }, { default: () => t("accounts.queryUsage") }),
        h(NButton, {
          size: "tiny",
          disabled: !a.hasRefreshToken || isBusy("token:" + a.id),
          loading: isBusy("token:" + a.id),
          onClick: () => void op(a, "token", "accounts.tokenDone")
        }, { default: () => t("accounts.token") }),
        h(NButton, {
          size: "tiny",
          disabled: a.kind !== "oauth",
          onClick: () => {
            reloginTarget.value = a;
            reloginShow.value = true;
          }
        }, { default: () => t("accounts.relogin") }),
        h(NButton, {
          size: "tiny",
          quaternary: a.status !== "disabled",
          loading: isBusy("status:" + a.id),
          onClick: () => void toggleStatus(a)
        }, { default: () => (a.status === "disabled" ? t("accounts.enable") : t("accounts.disable")) })
      ];
      /* 手机上没有空间铺按钮：全部收进 ⋯ 下拉。
         注意 NDropdown 的触发器是 default slot，写成 trigger slot 会渲染成空白 —— 
         之前「操作列没了」就是这么来的 */
      if (isMobile.value) {
        return h(NDropdown, {
          trigger: "click",
          options: moreOptions(a),
          onSelect: (k: string) => onMore(a, k)
        }, {
          default: () => h(NButton, { size: "tiny", quaternary: true, circle: true }, { default: () => "\u22ef" })
        });
      }
      if (wide.value) {
        return h(NSpace, { size: 4, wrap: false, justify: "end" }, {
          default: () => [
            ...primary,
            h(NButton, { size: "tiny", quaternary: true, loading: isBusy("revive:" + a.id), onClick: () => void op(a, "revive", "accounts.reviveDone") }, { default: () => t("accounts.revive") }),
            h(NButton, {
              size: "tiny",
              quaternary: true,
              disabled: !a.deviceId,
              loading: isBusy("share:" + a.id),
              onClick: () => void shareDevice(a)
            }, { default: () => t("accounts.shareDevice") }),
            h(NButton, { size: "tiny", quaternary: true, onClick: () => openRename(a) }, { default: () => t("accounts.rename") }),
            h(NButton, { size: "tiny", type: "error", ghost: true, loading: isBusy("delete:" + a.id), onClick: () => void remove(a) }, { default: () => t("common.delete") })
          ]
        });
      }
      return h(NSpace, { size: 4, wrap: false, justify: "end" }, {
        default: () => [
          ...primary,
          h(NDropdown, {
            trigger: "click",
            options: moreOptions(a),
            onSelect: (k: string) => onMore(a, k)
          }, {
            /* default 才是触发器插槽；写成 trigger 会渲染成空白 */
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

onMounted(() => void load());
</script>

<template>
  <div class="page">
    <n-card size="small" :title="t('accounts.subtitle', { n: rows.length })">
      <template #header-extra>
        <n-space align="center" :size="8">
          <n-button size="small" type="primary" @click="addShow = true">{{ t("accounts.add") }}</n-button>
          <n-button size="small" @click="batchShow = true">{{ t("accounts.batchImport") }}</n-button>
          <n-button size="small" :loading="isBusy('bulk-usage')" :disabled="isBusy('bulk-token')" @click="bulk('usage')">
            {{ t("accounts.usageAll") }}
          </n-button>
          <n-button size="small" :loading="isBusy('bulk-token')" :disabled="isBusy('bulk-usage')" @click="bulk('token')">
            {{ t("accounts.tokenAll") }}
          </n-button>
          <n-button size="small" quaternary :loading="isBusy('export')" @click="exportAccounts">
            {{ t("accounts.export") }}
          </n-button>
          <n-button size="small" quaternary :loading="loading" @click="load()">
            {{ t("accounts.refreshList") }}
          </n-button>
        </n-space>
      </template>

      <n-alert v-if="error" type="error" :bordered="false" style="margin-bottom: 10px;">{{ error }}</n-alert>

      <div ref="tableWrap" class="table-holder">
        <n-data-table
          :columns="columns"
          :data="rows"
          :loading="loading"
          :bordered="false"
          size="small"
          :row-key="(a: Account) => a.id"
          :scroll-x="scrollX"
        />
      </div>
    </n-card>

    <!-- 添加账号：弹窗而不是抽屉 —— 这是一次性操作，弹窗能把注意力收拢 -->
        <add-account-modal v-model:show="addShow" @done="load(true)" />

    <!-- 批量导入 -->
        <batch-import-modal v-model:show="batchShow" @done="load(true)" />

    <!-- 重新授权 -->
        <relogin-modal v-model:show="reloginShow" :account="reloginTarget" @done="load(true)" />

    <!-- 改备注名 -->
        <rename-account-modal
      v-model:show="rename.show"
      v-model:value="rename.value"
      :account="rename.target"
      @done="load(true)"
    />
  </div>
</template>
<style scoped>
@use "./styles.scss";
</style>
