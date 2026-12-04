<script setup lang="ts">
import { computed, h, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import {
  NAlert, NButton, NCard, NDataTable, NDropdown, NForm, NFormItem, NInput, NModal,
  NSpace, NTabPane, NTabs, NTag, NText, NTooltip, useDialog
} from "naive-ui";
import type { DataTableColumns } from "naive-ui";

import PageTitle from "../components/layout/PageTitle.vue";
import StatusTag from "../components/StatusTag.vue";
import UsageBars from "../components/UsageBars.vue";
import CopyField from "../components/CopyField.vue";
import { useAction, useAsync } from "../composables/useAsync";
import { dialogBox } from "../ui";
import { useNow } from "../composables/useNow";
import { countdown, expiresIn, timeAgo } from "../utils/format";
import { get, post, patch, del } from "../api/client";

interface UsageWindow { utilization: number | null; resetsAt: number | null; scopeLabel?: string }

interface Account {
  id: string;
  label: string;
  kind: "oauth" | "apikey";
  status: string;
  exhaustedUntil: number | null;
  usage: { ok: boolean; source: string; windows: Record<string, UsageWindow> };
  usageAt: number | null;
  email: string | null;
  expiresAt: number | null;
  errorCount: number;
  requestCount: number;
  lastError: string | null;
  cooldownUntil: number | null;
  apiKeyPreview: string | null;
  hasRefreshToken: boolean;
}

const { t } = useI18n();
/* 走模块级入口，不依赖「必须在 provider 内 setup」这个前提 */
const dialog = dialogBox.api;
const now = useNow();

const { data, loading, error, run } = useAsync(() => get<Account[]>("/accounts"));
const load = (silent = false): Promise<unknown> => run({ silent });
const { isBusy, exec } = useAction();

const rows = computed(() => data.value ?? []);

/* ---------- 单账号操作 ---------- */
/**
 * 单账号操作。
 * loading 键是 <动作>:<账号 id> —— 每个账号各自转圈，
 * 同时点三个「查用量」互不影响。
 */
async function op(a: Account, action: string, successKey: string): Promise<void> {
  const r = await exec(action + ":" + a.id, () => post("/accounts/" + a.id + "/" + action), { success: successKey });
  if (r.ok) await load(true);
}

async function remove(a: Account): Promise<void> {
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

/* 改备注名：以前用 window.prompt —— 浏览器原生弹窗，没法 i18n、样式也跟面板不一致 */
const rename = ref({ show: false, id: "", value: "" });

function openRename(a: Account): void {
  rename.value = { show: true, id: a.id, value: a.label };
}

async function submitRename(): Promise<void> {
  const r = await exec("rename:" + rename.value.id, () =>
    patch("/accounts/" + rename.value.id, { label: rename.value.value.trim() }), { success: "common.saved" });
  if (r.ok) {
    rename.value.show = false;
    await load(true);
  }
}

/* ---------- 批量 ---------- */
/* 批量按钮自己一个 loading 键，和单账号的键不冲突 */
async function bulk(kind: "usage" | "token"): Promise<void> {
  const r = await exec("bulk-" + kind, () => post("/accounts/" + kind, { all: true }));
  if (r.ok) await load(true);
}

/* ---------- 添加 ---------- */
const add = ref({ show: false, tab: "oauth", label: "", secret: "", state: "", url: "", code: "" });

function openAdd(): void {
  add.value = { show: true, tab: "oauth", label: "", secret: "", state: "", url: "", code: "" };
}

async function startOAuth(): Promise<void> {
  const r = await exec("oauth-start", () => post<{ state: string; authorizeUrl: string }>("/oauth/start"));
  if (!r.ok || !r.value) return;
  add.value.state = r.value.state;
  add.value.url = r.value.authorizeUrl;
  window.open(r.value.authorizeUrl, "_blank");
}

async function finishOAuth(): Promise<void> {
  if (!add.value.state || !add.value.code.trim()) return;
  const r = await exec("oauth-finish", () =>
    post("/oauth/finish", { state: add.value.state, code: add.value.code.trim() }), { success: "accounts.added" });
  if (r.ok) {
    add.value.show = false;
    await load();
  }
}

async function addBySecret(): Promise<void> {
  const secret = add.value.secret.trim();
  if (!secret) return;
  const r = await exec("add", () => post("/accounts", {
    kind: add.value.tab === "refresh" ? "oauth" : "apikey",
    secret,
    label: add.value.label.trim()
  }), { success: "accounts.added" });
  if (r.ok) {
    add.value.show = false;
    await load();
  }
}

/* ---------- 重新授权 ---------- */
const relogin = ref({ show: false, target: null as Account | null, state: "", url: "", code: "" });

async function openRelogin(a: Account): Promise<void> {
  relogin.value = { show: true, target: a, state: "", url: "", code: "" };
  const r = await exec("relogin-start:" + a.id, () =>
    post<{ state: string; authorizeUrl: string }>("/oauth/relogin/start", { id: a.id }));
  if (!r.ok || !r.value) {
    relogin.value.show = false;
    return;
  }
  relogin.value.state = r.value.state;
  relogin.value.url = r.value.authorizeUrl;
  window.open(r.value.authorizeUrl, "_blank");
}

async function finishRelogin(): Promise<void> {
  if (!relogin.value.state || !relogin.value.code.trim()) return;
  const r = await exec("relogin-finish", () =>
    post("/oauth/relogin/finish", { state: relogin.value.state, code: relogin.value.code.trim() }),
    { success: "accounts.relogined" });
  if (r.ok) {
    relogin.value.show = false;
    await load();
  }
}

/* ---------- 表格 ---------- */
function moreOptions(a: Account) {
  return [
    { label: t("accounts.token"), key: "token", disabled: !a.hasRefreshToken },
    { label: t("accounts.relogin"), key: "relogin", disabled: a.kind !== "oauth" },
    { label: t("accounts.revive"), key: "revive" },
    { label: t("accounts.reset"), key: "reset" },
    { label: t("accounts.rename"), key: "rename" },
    { label: t("accounts.remove"), key: "remove" }
  ];
}

function onMore(a: Account, key: string): void {
  if (key === "token") void op(a, "token", "accounts.tokenDone");
  else if (key === "relogin") void openRelogin(a);
  else if (key === "revive") void op(a, "revive", "accounts.reviveDone");
  else if (key === "reset") void op(a, "reset", "accounts.resetDone");
  else if (key === "rename") openRename(a);
  else if (key === "remove") void remove(a);
}

/**
 * 展示用的状态。
 *
 * 后端的 AccountStatus 只有 active / disabled / error / exhausted ——
 * 「冷却中」不是一个状态，而是 active 加上一个还没到期的 cooldownUntil。
 * 不在这儿翻一下，界面上就会把一个正在冷却的号显示成「可用」。
 */
function displayStatus(a: Account): string {
  if (a.status === "active" && a.cooldownUntil && a.cooldownUntil * 1000 > now.value) return "cooling";
  return a.status;
}

function countdownOf(a: Account): string {
  const until = a.cooldownUntil ?? (a.status === "exhausted" ? a.exhaustedUntil : null);
  if (!until || until * 1000 <= now.value) return "";
  return countdown(until * 1000, now.value);
}

const columns = computed<DataTableColumns<Account>>(() => [
  {
    title: t("accounts.colAccount"), key: "label", minWidth: 200,
    render: (a) => h("div", { style: "display:flex;flex-direction:column;gap:2px" }, [
      h("div", { style: "display:flex;align-items:center;gap:6px" }, [
        h("span", { style: "font-weight:500" }, a.label),
        h(NTag, { size: "tiny", type: a.kind === "oauth" ? "info" : "default" }, {
          default: () => (a.kind === "oauth" ? t("accounts.kindOauth") : t("accounts.kindKey"))
        })
      ]),
      h(NText, { depth: 3, style: "font-size:11px" }, {
        default: () => a.email || a.apiKeyPreview || a.id
      })
    ])
  },
  {
    title: t("accounts.colStatus"), key: "status", width: 150,
    render: (a) => h(NSpace, { size: 4, align: "center" }, {
      default: () => [
        h(StatusTag, { status: displayStatus(a), countdown: countdownOf(a) }),
        a.lastError
          ? h(NTooltip, {}, {
              trigger: () => h(NText, { type: "error", style: "font-size:11px;cursor:help" }, { default: () => "!" }),
              default: () => a.lastError
            })
          : null
      ]
    })
  },
  {
    title: t("accounts.colUsage"), key: "usage", width: 230,
    render: (a) => h(UsageBars, { windows: a.usage.windows }, {
      empty: () => (a.usage.ok ? t("accounts.noWindowData") : a.usage.source === "none" ? t("accounts.notQueried") : t("accounts.queryFailed"))
    })
  },
  {
    title: t("accounts.colRequests"), key: "requestCount", width: 120,
    render: (a) => h(NText, { depth: 2, style: "font-size:12px" }, {
      default: () => t("accounts.requests", { n: a.requestCount }) +
        (a.errorCount ? " · " + t("accounts.errors", { n: a.errorCount }) : "")
    })
  },
  {
    title: t("accounts.colCredential"), key: "cred", width: 140,
    render: (a) => h(NText, { depth: 3, style: "font-size:11px" }, {
      default: () => (a.kind === "apikey" ? "Console Key" : expiresIn(t, a.expiresAt, now.value))
    })
  },
  {
    title: t("accounts.colUsageAt"), key: "usageAt", width: 110,
    render: (a) => h(NText, { depth: 3, style: "font-size:11px" }, { default: () => timeAgo(t, a.usageAt, now.value) })
  },
  {
    title: t("accounts.colActions"), key: "act", width: 190, align: "right",
    render: (a) => h(NSpace, { justify: "end", size: "small" }, {
      default: () => [
        h(NButton, {
          size: "tiny",
          loading: isBusy("usage:" + a.id),
          disabled: isBusy("refresh:" + a.id),
          onClick: () => void op(a, "usage", "accounts.usageDone")
        }, { default: () => t("accounts.queryUsage") }),
        h(NButton, {
          size: "tiny",
          loading: isBusy("refresh:" + a.id),
          disabled: isBusy("usage:" + a.id),
          onClick: () => void op(a, "refresh", "common.updated")
        }, { default: () => t("accounts.refreshInfo") }),
        h(NDropdown, {
          trigger: "click", options: moreOptions(a), onSelect: (k: string) => onMore(a, k)
        }, { default: () => h(NButton, { size: "tiny", quaternary: true }, { default: () => "⋯" }) })
      ]
    })
  }
]);

onMounted(() => void load());
</script>

<template>
  <page-title :title="t('accounts.title')" :subtitle="t('accounts.subtitle', { n: rows.length })" />

  <n-card size="small">
    <template #header>
      <n-space align="center" :size="8">
        <n-button size="small" type="primary" @click="openAdd">{{ t('accounts.add') }}</n-button>
        <n-button size="small" :loading="isBusy('bulk-usage')" :disabled="isBusy('bulk-token')" @click="bulk('usage')">
          {{ t('accounts.usageAll') }}
        </n-button>
        <n-button size="small" :loading="isBusy('bulk-token')" :disabled="isBusy('bulk-usage')" @click="bulk('token')">
          {{ t('accounts.tokenAll') }}
        </n-button>
        <n-button size="small" quaternary @click="load()">{{ t('accounts.refreshList') }}</n-button>
      </n-space>
    </template>
    <n-data-table :columns="columns" :data="rows" :loading="loading" :bordered="false" size="small"
      :row-key="(a: Account) => a.id" />
  </n-card>

  <!-- 添加账号 -->
  <n-modal v-model:show="add.show" preset="card" style="width: 620px;" :title="t('accounts.addTitle')">
    <n-tabs v-model:value="add.tab" type="line">
      <n-tab-pane name="oauth" :tab="t('accounts.tabOAuth')">
        <n-space vertical size="medium">
          <n-alert type="info" :bordered="false" style="font-size: 12px;">{{ t('accounts.oauthHint') }}</n-alert>
          <n-button :loading="isBusy('oauth-start')" @click="startOAuth">{{ t('accounts.startAuth') }}</n-button>
          <copy-field v-if="add.url" :value="add.url" textarea />
          <n-input v-model:value="add.code" :placeholder="t('accounts.pasteCode')" />
          <n-button type="primary" :loading="isBusy('oauth-finish')" :disabled="!add.state" @click="finishOAuth">
            {{ t('accounts.finishAdd') }}
          </n-button>
        </n-space>
      </n-tab-pane>

      <n-tab-pane name="refresh" :tab="t('accounts.tabRefresh')">
        <n-space vertical>
          <n-form label-placement="top">
            <n-form-item :label="t('accounts.label')">
              <n-input v-model:value="add.label" :placeholder="t('accounts.labelPlaceholder')" />
            </n-form-item>
            <n-form-item :label="t('accounts.refreshToken')">
              <n-input v-model:value="add.secret" type="textarea" :autosize="{ minRows: 2, maxRows: 4 }" />
            </n-form-item>
          </n-form>
          <n-button type="primary" :loading="isBusy('add')" @click="addBySecret">{{ t('accounts.add') }}</n-button>
        </n-space>
      </n-tab-pane>

      <n-tab-pane name="apikey" :tab="t('accounts.tabKey')">
        <n-space vertical>
          <n-form label-placement="top">
            <n-form-item :label="t('accounts.label')">
              <n-input v-model:value="add.label" :placeholder="t('accounts.labelPlaceholder')" />
            </n-form-item>
            <n-form-item :label="t('accounts.apiKey')">
              <n-input v-model:value="add.secret" type="password" show-password-on="click" />
            </n-form-item>
          </n-form>
          <n-button type="primary" :loading="isBusy('add')" @click="addBySecret">{{ t('accounts.add') }}</n-button>
        </n-space>
      </n-tab-pane>
    </n-tabs>
  </n-modal>

  <!-- 重新授权 -->
  <n-modal v-model:show="relogin.show" preset="card" style="width: 620px;"
    :title="t('accounts.reloginTitle', { name: relogin.target?.label ?? '' })">
    <n-space vertical>
      <n-alert type="info" :bordered="false" style="font-size: 12px;">{{ t('accounts.reloginHint') }}</n-alert>
      <copy-field v-if="relogin.url" :value="relogin.url" textarea />
      <n-input v-model:value="relogin.code" :placeholder="t('accounts.pasteCode')" />
      <n-button type="primary" :loading="isBusy('relogin-finish')" :disabled="!relogin.state" @click="finishRelogin">
        {{ t('accounts.finishRelogin') }}
      </n-button>
    </n-space>
  </n-modal>

  <!-- 改备注名 -->
  <n-modal v-model:show="rename.show" preset="card" style="width: 420px;" :title="t('accounts.renameTitle')">
    <n-form label-placement="top">
      <n-form-item :label="t('accounts.label')">
        <n-input v-model:value="rename.value" :placeholder="t('accounts.renamePlaceholder')" @keyup.enter="submitRename" />
      </n-form-item>
    </n-form>
    <template #footer>
      <n-space justify="end">
        <n-button @click="rename.show = false">{{ t('common.cancel') }}</n-button>
        <n-button type="primary" :loading="isBusy('rename:' + rename.id)" @click="submitRename">{{ t('common.save') }}</n-button>
      </n-space>
    </template>
  </n-modal>
</template>
