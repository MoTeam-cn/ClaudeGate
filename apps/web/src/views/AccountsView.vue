<script setup lang="ts">
import { computed, h, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import {
  NAlert, NButton, NCard, NDataTable, NDrawer, NDrawerContent, NDropdown, NForm,
  NFormItem, NIcon, NInput, NSpace, NSpin, NTabPane, NTabs, NTag, NTooltip
} from "naive-ui";
import type { DataTableColumns } from "naive-ui";
import { ArrowDownOutline, EllipsisHorizontal, RefreshOutline } from "@vicons/ionicons5";

import StatusTag from "../components/StatusTag.vue";
import UsageBars from "../components/UsageBars.vue";
import CopyField from "../components/CopyField.vue";
import { useAction, useAsync } from "../composables/useAsync";
import { useNow } from "../composables/useNow";
import { dialogBox } from "../ui";
import { countdown, expiresIn } from "../utils/format";
import { get, post, patch, del } from "../api/client";

interface UsageWindow {
  utilization: number | null;
  resetsAt: number | null;
  scopeLabel?: string;
}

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
async function bulk(kind: "usage" | "token"): Promise<void> {
  const r = await exec("bulk-" + kind, () => post("/accounts/" + kind, { all: true }));
  if (r.ok) await load(true);
}

/* ---------- 添加（抽屉，比弹窗更适合分步） ---------- */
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

function countdownOf(a: Account): string {
  const until = a.cooldownUntil ?? (a.status === "exhausted" ? a.exhaustedUntil : null);
  if (!until || until * 1000 <= now.value) return "";
  return countdown(until * 1000, now.value);
}

function moreOptions(a: Account) {
  return [
    { label: t("accounts.token"), key: "token", disabled: !a.hasRefreshToken },
    { label: t("accounts.relogin"), key: "relogin", disabled: a.kind !== "oauth" },
    { type: "divider", key: "d1" },
    { label: t("accounts.revive"), key: "revive" },
    { label: t("accounts.reset"), key: "reset" },
    { label: t("accounts.rename"), key: "rename" },
    { type: "divider", key: "d2" },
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

/* ---------- 表格 ---------- */
const columns = computed<DataTableColumns<Account>>(() => [
  {
    title: t("accounts.colAccount"),
    key: "label",
    minWidth: 190,
    render: (a) => h("div", { style: "min-width:0" }, [
      h("div", { class: "cell" }, [
        h(NTag, { size: "tiny", bordered: false, type: a.kind === "oauth" ? "info" : "default" }, {
          default: () => (a.kind === "oauth" ? t("accounts.kindOauth") : t("accounts.kindKey"))
        }),
        h("span", { style: "font-weight:500" }, a.label)
      ]),
      h("div", { class: "cell-sub" }, a.email ?? a.apiKeyPreview ?? "—")
    ])
  },
  {
    title: t("accounts.colStatus"),
    key: "status",
    width: 130,
    render: (a) => h("div", { class: "stack", style: "gap:3px" }, [
      h(StatusTag, { status: displayStatus(a), countdown: countdownOf(a) }),
      a.lastError
        ? h(NTooltip, { trigger: "hover" }, {
            trigger: () => h("div", { class: "cell-sub", style: "max-width:118px;overflow:hidden;text-overflow:ellipsis" },
              a.lastError ?? ""),
            default: () => a.lastError ?? ""
          })
        : null
    ])
  },
  {
    title: t("accounts.colUsage"),
    key: "usage",
    minWidth: 190,
    render: (a) => h(UsageBars, { windows: a.usage?.windows ?? {}, max: 2 })
  },
  {
    title: t("accounts.colRequests"),
    key: "requestCount",
    width: 96,
    align: "right",
    sorter: (x, y) => x.requestCount - y.requestCount,
    render: (a) => h("div", { style: "text-align:right" }, [
      h("div", { class: "num" }, String(a.requestCount)),
      a.errorCount > 0
        ? h("div", { class: "cell-sub" }, h("span", { style: "color:var(--cg-danger)" }, "err " + a.errorCount))
        : null
    ])
  },
  {
    title: t("accounts.colCredential"),
    key: "expiresAt",
    width: 150,
    render: (a) => h("div", { class: "cell-sub" }, a.kind === "oauth" ? expiresIn(t, a.expiresAt, now.value) : "API Key")
  },
  {
    title: t("accounts.colActions"),
    key: "act",
    width: 104,
    align: "right",
    render: (a) => h(NSpace, { justify: "end", size: 4, wrap: false }, {
      default: () => [
        h(NTooltip, { trigger: "hover" }, {
          trigger: () => h(NButton, {
            size: "tiny",
            quaternary: true,
            loading: isBusy("usage:" + a.id),
            onClick: () => void op(a, "usage", "accounts.usageDone")
          }, { icon: () => h(NIcon, null, { default: () => h(RefreshOutline) }) }),
          default: () => t("accounts.queryUsage")
        }),
        h(NDropdown, {
          trigger: "click",
          options: moreOptions(a),
          onSelect: (k: string) => onMore(a, k)
        }, {
          trigger: () => h(NButton, { size: "tiny", quaternary: true }, {
            icon: () => h(NIcon, null, { default: () => h(EllipsisHorizontal) })
          })
        })
      ]
    })
  }
]);

onMounted(() => void load());
</script>

<template>
  <div class="page">
    <n-card size="small">
      <template #header>
        <div class="row" style="gap:8px">
          <n-button size="small" type="primary" @click="openAdd">
            {{ t("accounts.add") }}
          </n-button>
          <n-button size="small" :loading="isBusy('bulk-usage')" :disabled="isBusy('bulk-token')" @click="bulk('usage')">
            {{ t("accounts.usageAll") }}
          </n-button>
          <n-button size="small" :loading="isBusy('bulk-token')" :disabled="isBusy('bulk-usage')" @click="bulk('token')">
            {{ t("accounts.tokenAll") }}
          </n-button>
          <div class="spacer" />
          <n-button size="small" quaternary :loading="loading" @click="load()">
            <template #icon><n-icon :component="ArrowDownOutline" /></template>
            {{ t("accounts.refreshList") }}
          </n-button>
        </div>
      </template>

      <n-alert v-if="error" type="error" :bordered="false" style="margin-bottom: 10px;">{{ error }}</n-alert>

      <n-data-table
        :columns="columns"
        :data="rows"
        :loading="loading"
        :bordered="false"
        size="small"
        :row-key="(a: Account) => a.id"
        :scroll-x="880"
      />
    </n-card>

    <!-- 添加：抽屉里分三个 tab，比一个弹窗塞三种输入好读 -->
    <n-drawer v-model:show="add.show" :width="460" placement="right">
      <n-drawer-content :title="t('accounts.addTitle')" closable>
        <n-tabs v-model:value="add.tab" type="line" animated>
          <n-tab-pane name="oauth" :tab="t('accounts.tabOAuth')">
            <div class="stack">
              <div class="dim" style="font-size: 12.5px;">{{ t("accounts.oauthHint") }}</div>
              <n-button type="primary" :loading="isBusy('oauth-start')" @click="startOAuth">
                {{ t("accounts.startAuth") }}
              </n-button>
              <template v-if="add.url">
                <div class="faint" style="font-size: 11.5px;">{{ t("accounts.pasteCode") }}</div>
                <copy-field :value="add.url" />
                <n-input v-model:value="add.code" :placeholder="t('accounts.pasteCode')" @keyup.enter="finishOAuth" />
                <n-button type="primary" :loading="isBusy('oauth-finish')" :disabled="!add.state" @click="finishOAuth">
                  {{ t("accounts.finishAdd") }}
                </n-button>
              </template>
            </div>
          </n-tab-pane>

          <n-tab-pane name="refresh" :tab="t('accounts.tabRefresh')">
            <div class="stack">
              <n-form label-placement="top" :show-feedback="false">
                <n-form-item :label="t('accounts.label')">
                  <n-input v-model:value="add.label" :placeholder="t('accounts.labelPlaceholder')" />
                </n-form-item>
                <n-form-item :label="t('accounts.refreshToken')">
                  <n-input v-model:value="add.secret" type="textarea" :autosize="{ minRows: 3, maxRows: 6 }" />
                </n-form-item>
              </n-form>
              <n-button type="primary" :loading="isBusy('add')" @click="addBySecret">{{ t("accounts.add") }}</n-button>
            </div>
          </n-tab-pane>

          <n-tab-pane name="key" :tab="t('accounts.tabKey')">
            <div class="stack">
              <n-form label-placement="top" :show-feedback="false">
                <n-form-item :label="t('accounts.label')">
                  <n-input v-model:value="add.label" :placeholder="t('accounts.labelPlaceholder')" />
                </n-form-item>
                <n-form-item :label="t('accounts.apiKey')">
                  <n-input v-model:value="add.secret" type="textarea" :autosize="{ minRows: 3, maxRows: 6 }" />
                </n-form-item>
              </n-form>
              <n-button type="primary" :loading="isBusy('add')" @click="addBySecret">{{ t("accounts.add") }}</n-button>
            </div>
          </n-tab-pane>
        </n-tabs>
      </n-drawer-content>
    </n-drawer>

    <!-- 重新授权 -->
    <n-drawer v-model:show="relogin.show" :width="460" placement="right">
      <n-drawer-content :title="t('accounts.reloginTitle')" closable>
        <n-spin :show="isBusy('relogin-start:' + (relogin.target?.id ?? ''))">
          <div class="stack">
            <div class="dim" style="font-size: 12.5px;">{{ t("accounts.reloginHint") }}</div>
            <copy-field v-if="relogin.url" :value="relogin.url" />
            <n-input v-model:value="relogin.code" :placeholder="t('accounts.pasteCode')" @keyup.enter="finishRelogin" />
            <n-button type="primary" :loading="isBusy('relogin-finish')" :disabled="!relogin.state" @click="finishRelogin">
              {{ t("accounts.finishRelogin") }}
            </n-button>
          </div>
        </n-spin>
      </n-drawer-content>
    </n-drawer>

    <!-- 改备注名 -->
    <n-drawer v-model:show="rename.show" :width="400" placement="right">
      <n-drawer-content :title="t('accounts.renameTitle')" closable>
        <div class="stack">
          <n-input v-model:value="rename.value" :placeholder="t('accounts.renamePlaceholder')" @keyup.enter="submitRename" />
          <div class="row">
            <div class="spacer" />
            <n-button @click="rename.show = false">{{ t("common.cancel") }}</n-button>
            <n-button type="primary" :loading="isBusy('rename:' + rename.id)" @click="submitRename">
              {{ t("common.save") }}
            </n-button>
          </div>
        </div>
      </n-drawer-content>
    </n-drawer>
  </div>
</template>
