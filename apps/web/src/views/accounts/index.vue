<script setup lang="ts">
const addShow = ref(false);
const detailShow = ref(false);
const detailTarget = ref<Account | null>(null);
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
import { buildAccountsColumns, type ActionItem } from "./use-accounts-columns";
import type { Account } from "./types";
import RenameAccountModal from "./parts/RenameAccountModal.vue";
import AccountDetailModal from "./parts/AccountDetailModal.vue";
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
 * 停用 / 恢复调度。
 *
 * 与「禁用」的区别在于凭据要不要继续维护：
 *   停用 suspended → 不参与调度，但 access_token 照换、额度照查
 *   禁用 disabled  → 彻底不管，什么都不做
 * 所以这里绝不能复用 toggleStatus —— 两者写的是不同状态。
 */
async function toggleSuspend(a: Account): Promise<void> {
  const next = a.status === "suspended" ? "active" : "suspended";
  const r = await exec("suspend:" + a.id, () => patch("/accounts/" + a.id, { status: next }), {
    success: next === "suspended" ? "accounts.suspendedDone" : "accounts.resumedDone"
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

/**
 * 账号的全部操作 —— **唯一清单**。
 *
 * primary 的那几项在宽屏直接露成按钮，其余收进 ⋯；手机端全部收进 ⋯。
 * 以前手机用的是一份独立的 moreOptions，里面漏了「详情」「查用量」，
 * 导致手机上根本没有这两个最常用的操作。以后加操作只改这里一处。
 */
function actionsOf(a: Account): ActionItem[] {
  return [
    { key: "detail", label: t("accounts.actionDetail"), primary: true },
    { key: "usage", label: t("accounts.queryUsage"), primary: true, busyKey: "usage:" + a.id },
    { key: "token", label: t("accounts.token"), primary: true, disabled: !a.hasRefreshToken, busyKey: "token:" + a.id },
    { key: "relogin", label: t("accounts.relogin"), primary: true, disabled: a.kind !== "oauth" },
    {
      key: "status",
      label: a.status === "disabled" ? t("accounts.enable") : t("accounts.disable"),
      primary: true,
      busyKey: "status:" + a.id
    },
    {
      key: "suspend",
      label: a.status === "suspended" ? t("accounts.resumeScheduling") : t("accounts.suspendScheduling"),
      busyKey: "suspend:" + a.id
    },
    { key: "d1", label: "", divider: true },
    { key: "share", label: t("accounts.shareDevice"), disabled: !a.deviceId, busyKey: "share:" + a.id },
    { key: "revive", label: t("accounts.revive"), busyKey: "revive:" + a.id },
    { key: "reset", label: t("accounts.reset"), busyKey: "reset:" + a.id },
    { key: "rename", label: t("accounts.rename") },
    { key: "d2", label: "", divider: true },
    { key: "remove", label: t("common.delete"), danger: true, busyKey: "delete:" + a.id }
  ];
}

function onMore(a: Account, key: string): void {
  if (key === "detail") {
    detailTarget.value = a;
    detailShow.value = true;
  }
  else if (key === "usage") void op(a, "usage", "accounts.usageDone");
  else if (key === "share") void shareDevice(a);
  else if (key === "token") void op(a, "token", "accounts.tokenDone");
  else if (key === "relogin") {
    reloginTarget.value = a;
    reloginShow.value = true;
  } else if (key === "revive") void op(a, "revive", "accounts.reviveDone");
  else if (key === "status") void toggleStatus(a);
  else if (key === "suspend") void toggleSuspend(a);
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

const { allColumns, columns, scrollX } = buildAccountsColumns({
  t, now, isBusy, wide, isMobile,
  op, shareDevice, toggleStatus, remove, openRename,
  displayStatus, countdownOf, actionsOf, onMore,
  openDetail: (a: Account) => {
    detailTarget.value = a;
    detailShow.value = true;
  },
  openRelogin: (a: Account) => {
    reloginTarget.value = a;
    reloginShow.value = true;
  }
});

onMounted(() => void load());
</script>

<template>
  <div class="page">
    <n-card size="small" :title="t('accounts.subtitle', { n: rows.length })">
      <template #header-extra>
        <n-space align="center" :size="8">
          <n-button size="small" type="primary" data-tour="accounts-add" @click="addShow = true">{{ t("accounts.add") }}</n-button>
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
        <account-detail-modal v-model:show="detailShow" :account="detailTarget" />
    <rename-account-modal
      v-model:show="rename.show"
      v-model:value="rename.value"
      :account="rename.target"
      @done="load(true)"
    />
  </div>
</template>
