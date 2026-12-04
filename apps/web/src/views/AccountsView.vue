<script setup lang="ts">
import { computed, h, onBeforeUnmount, onMounted, ref } from "vue";
import {
  NButton, NCard, NDataTable, NSpace, NTag, NText, NDropdown, NModal, NInput, NForm,
  NFormItem, NAlert, NRadioGroup, NRadio, NTabs, NTabPane, NPopconfirm, NTooltip,
  NProgress, useMessage, useDialog
} from "naive-ui";
import type { DataTableColumns } from "naive-ui";
import { get, post, patch, del, errText } from "../api/client";

interface Window { utilization: number | null; resetsAt: number | null; status?: string; scopeLabel?: string }
interface Account {
  id: string; label: string; kind: "oauth" | "apikey"; status: string;
  exhaustedUntil: number | null; exhaustedReason: string | null;
  usage: { source: string; ok: boolean; error: string | null; subscriptionType: string | null;
    extraUsage: unknown; windows: Record<string, Window> };
  usageAt: number | null;
  rateLimit: { unifiedStatus?: string; dimensions?: unknown } | null;
  email: string | null; deviceId: string | null; accountUuid: string | null;
  mode: string | null; scope: string | null; expiresAt: number | null;
  errorCount: number; requestCount: number; lastError: string | null;
  cooldownUntil: number | null; weight: number;
  hasAccessToken: boolean; hasRefreshToken: boolean; hasApiKey: boolean;
  apiKeyPreview: string | null; createdAt: number; updatedAt: number;
}

const message = useMessage();
const dialog = useDialog();

const rows = ref<Account[]>([]);
const loading = ref(false);
const busyIds = ref<Set<string>>(new Set());
const now = ref(Date.now());
let ticker: ReturnType<typeof setInterval> | null = null;

/* ---------- 加载 ---------- */
async function load(silent = false): Promise<void> {
  if (!silent) loading.value = true;
  try {
    rows.value = await get<Account[]>("/accounts");
  } catch (e) {
    message.error("读取号池失败：" + errText(e));
  } finally {
    loading.value = false;
  }
}

function mark(id: string, on: boolean): void {
  const s = new Set(busyIds.value);
  if (on) s.add(id); else s.delete(id);
  busyIds.value = s;
}

/* ---------- 单账号操作 ---------- */
async function doUsage(a: Account): Promise<void> {
  mark(a.id, true);
  try {
    await post("/accounts/" + a.id + "/usage");
    await load(true);
  } catch (e) {
    message.error("查用量失败：" + errText(e));
  } finally {
    mark(a.id, false);
  }
}

async function doRefresh(a: Account): Promise<void> {
  mark(a.id, true);
  try {
    await post("/accounts/" + a.id + "/refresh");
    await load(true);
  } catch (e) {
    message.error("刷新失败：" + errText(e));
  } finally {
    mark(a.id, false);
  }
}

async function doToken(a: Account): Promise<void> {
  mark(a.id, true);
  try {
    await post("/accounts/" + a.id + "/token");
    message.success("已刷新凭证");
    await load(true);
  } catch (e) {
    message.error("刷新凭证失败：" + errText(e));
  } finally {
    mark(a.id, false);
  }
}

async function doRevive(a: Account): Promise<void> {
  mark(a.id, true);
  try {
    await post("/accounts/" + a.id + "/revive");
    message.success("已恢复");
    await load(true);
  } catch (e) {
    message.error("恢复失败：" + errText(e));
  } finally {
    mark(a.id, false);
  }
}

async function doReset(a: Account): Promise<void> {
  mark(a.id, true);
  try {
    await post("/accounts/" + a.id + "/reset");
    message.success("已重置状态");
    await load(true);
  } catch (e) {
    message.error("重置失败：" + errText(e));
  } finally {
    mark(a.id, false);
  }
}

async function doRemove(a: Account): Promise<void> {
  try {
    await del("/accounts/" + a.id);
    message.success("已删除");
    await load(true);
  } catch (e) {
    message.error("删除失败：" + errText(e));
  }
}

async function rename(a: Account): Promise<void> {
  const next = window.prompt("新的备注名", a.label);
  if (next === null) return;
  try {
    await patch("/accounts/" + a.id, { label: next.trim() });
    await load(true);
  } catch (e) {
    message.error("改名失败：" + errText(e));
  }
}

/* ---------- 批量 ---------- */
const batchBusy = ref("");

async function refreshAllTokens(): Promise<void> {
  batchBusy.value = "token";
  try {
    const r = await post<{ refreshed: number; failed: number }>("/accounts/token", { all: true });
    message.success("刷新 " + (r?.refreshed ?? 0) + " 个，失败 " + (r?.failed ?? 0) + " 个");
    await load(true);
  } catch (e) {
    message.error("批量刷新凭证失败：" + errText(e));
  } finally {
    batchBusy.value = "";
  }
}

async function usageAll(): Promise<void> {
  batchBusy.value = "usage";
  try {
    await post("/accounts/usage", { all: true });
    await load(true);
  } catch (e) {
    message.error("批量查用量失败：" + errText(e));
  } finally {
    batchBusy.value = "";
  }
}

/* ---------- 添加账号 ---------- */
const showAdd = ref(false);
const addTab = ref("oauth");
const addLabel = ref("");
const addSecret = ref("");
const addBusy = ref(false);

/* OAuth 流程 */
const oauthState = ref("");
const oauthUrl = ref("");
const oauthCode = ref("");

function openAdd(): void {
  addTab.value = "oauth";
  addLabel.value = "";
  addSecret.value = "";
  oauthState.value = "";
  oauthUrl.value = "";
  oauthCode.value = "";
  showAdd.value = true;
}

async function startOAuth(): Promise<void> {
  addBusy.value = true;
  try {
    const r = await post<{ state: string; authorizeUrl: string }>("/oauth/start");
    oauthState.value = r.state;
    oauthUrl.value = r.authorizeUrl;
    window.open(r.authorizeUrl, "_blank");
  } catch (e) {
    message.error("开始授权失败：" + errText(e));
  } finally {
    addBusy.value = false;
  }
}

async function finishOAuth(): Promise<void> {
  if (!oauthState.value || !oauthCode.value.trim()) {
    message.warning("先点「开始授权」，再把回调地址里的 code 粘进来");
    return;
  }
  addBusy.value = true;
  try {
    await post("/oauth/finish", { state: oauthState.value, code: oauthCode.value.trim() });
    message.success("账号已添加");
    showAdd.value = false;
    await load();
  } catch (e) {
    message.error("完成授权失败：" + errText(e));
  } finally {
    addBusy.value = false;
  }
}

async function addBySecret(): Promise<void> {
  const secret = addSecret.value.trim();
  if (!secret) {
    message.warning("请输入凭据");
    return;
  }
  addBusy.value = true;
  try {
    await post("/accounts", {
      kind: addTab.value === "refresh" ? "oauth" : "apikey",
      secret,
      label: addLabel.value.trim()
    });
    message.success("账号已添加");
    showAdd.value = false;
    await load();
  } catch (e) {
    message.error("添加失败：" + errText(e));
  } finally {
    addBusy.value = false;
  }
}

/* ---------- 重新授权 ---------- */
const showRelogin = ref(false);
const reloginTarget = ref<Account | null>(null);
const reloginState = ref("");
const reloginUrl = ref("");
const reloginCode = ref("");
const reloginBusy = ref(false);

async function openRelogin(a: Account): Promise<void> {
  reloginTarget.value = a;
  reloginState.value = "";
  reloginUrl.value = "";
  reloginCode.value = "";
  showRelogin.value = true;
  reloginBusy.value = true;
  try {
    const r = await post<{ state: string; authorizeUrl: string }>("/oauth/relogin/start", { id: a.id });
    reloginState.value = r.state;
    reloginUrl.value = r.authorizeUrl;
    window.open(r.authorizeUrl, "_blank");
  } catch (e) {
    message.error("开始重新授权失败：" + errText(e));
    showRelogin.value = false;
  } finally {
    reloginBusy.value = false;
  }
}

async function finishRelogin(): Promise<void> {
  if (!reloginState.value || !reloginCode.value.trim()) {
    message.warning("请先粘贴授权码");
    return;
  }
  reloginBusy.value = true;
  try {
    await post("/oauth/relogin/finish", { state: reloginState.value, code: reloginCode.value.trim() });
    message.success("已重新授权");
    showRelogin.value = false;
    await load();
  } catch (e) {
    message.error("重新授权失败：" + errText(e));
  } finally {
    reloginBusy.value = false;
  }
}

/* ---------- 展示工具 ---------- */
const WINDOW_LABEL: Record<string, string> = {
  five_hour: "5 小时", fiveHour: "5 小时", "5h": "5 小时",
  seven_day: "7 天", sevenDay: "7 天", "7d": "7 天",
  seven_day_opus: "7 天 Opus", seven_day_sonnet: "7 天 Sonnet",
  seven_day_oauth_apps: "7 天 OAuth"
};

function windowLabel(k: string): string {
  return WINDOW_LABEL[k] ?? k;
}

function windowEntries(a: Account): Array<{ k: string; w: Window }> {
  return Object.entries(a.usage.windows ?? {})
    .filter(([, w]) => w && w.utilization !== null && w.utilization !== undefined)
    .slice(0, 2)
    .map(([k, w]) => ({ k, w }));
}

function statusType(s: string): "success" | "warning" | "error" | "default" | "info" {
  if (s === "active") return "success";
  if (s === "cooling") return "warning";
  if (s === "exhausted") return "error";
  if (s === "error") return "error";
  return "default";
}

const STATUS_LABEL: Record<string, string> = {
  active: "可用", cooling: "冷却中", exhausted: "额度耗尽", disabled: "已停用", error: "出错"
};

function statusLabel(a: Account): string {
  const base = STATUS_LABEL[a.status] ?? a.status;
  const until = a.cooldownUntil ?? (a.status === "exhausted" ? a.exhaustedUntil : null);
  if (!until || until <= now.value) return base;
  const left = Math.max(0, Math.round((until - now.value) / 1000));
  const mm = Math.floor(left / 60);
  const ss = left % 60;
  return base + " " + mm + ":" + String(ss).padStart(2, "0");
}

function expireText(ts: number | null): string {
  if (!ts) return "—";
  const left = Math.round((ts * 1000 - now.value) / 60000);
  if (left <= 0) return "已过期";
  if (left < 60) return left + " 分钟后";
  return Math.round(left / 60) + " 小时后";
}

function ago(ts: number | null): string {
  if (!ts) return "从未";
  const s = Math.round((now.value - ts) / 1000);
  if (s < 60) return s + " 秒前";
  if (s < 3600) return Math.round(s / 60) + " 分钟前";
  return Math.round(s / 3600) + " 小时前";
}

/* ---------- 列 ---------- */
const moreOptions = (a: Account) => [
  { label: "刷新凭证（用 refresh_token 换）", key: "token", disabled: !a.hasRefreshToken },
  { label: "重新授权（重新登录这个号）", key: "relogin", disabled: a.kind !== "oauth" },
  { label: "恢复额度（清掉封印）", key: "revive" },
  { label: "重置状态（清冷却与错误计数）", key: "reset" },
  { label: "改备注名", key: "rename" },
  { label: "删除账号", key: "delete" }
];

function onMore(a: Account, key: string): void {
  if (key === "token") void doToken(a);
  else if (key === "relogin") void openRelogin(a);
  else if (key === "revive") void doRevive(a);
  else if (key === "reset") void doReset(a);
  else if (key === "rename") void rename(a);
  else if (key === "delete") {
    dialog.warning({
      title: "删除账号",
      content: "删除「" + a.label + "」后不可恢复，确定？",
      positiveText: "删除",
      negativeText: "取消",
      onPositiveClick: () => void doRemove(a)
    });
  }
}

const columns: DataTableColumns<Account> = [
  {
    title: "账号", key: "label", minWidth: 200,
    render: (a) => h("div", { style: "display:flex;flex-direction:column;gap:2px" }, [
      h("div", { style: "display:flex;align-items:center;gap:6px" }, [
        h("span", { style: "font-weight:500" }, a.label),
        h(NTag, { size: "tiny", type: a.kind === "oauth" ? "info" : "default" },
          { default: () => (a.kind === "oauth" ? "订阅" : "Console") })
      ]),
      h(NText, { depth: 3, style: "font-size:11px" }, {
        default: () => a.email || a.apiKeyPreview || a.id
      })
    ])
  },
  {
    title: "状态", key: "status", width: 130,
    render: (a) => h(NSpace, { size: 4, align: "center" }, {
      default: () => [
        h(NTag, { size: "small", type: statusType(a.status) }, { default: () => statusLabel(a) }),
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
    title: "用量", key: "usage", width: 230,
    render: (a) => {
      const list = windowEntries(a);
      if (!list.length) {
        return h(NText, { depth: 3, style: "font-size:11px" }, {
          default: () => (a.usage.ok ? "无窗口数据" : a.usage.source === "none" ? "未查询" : "查询失败")
        });
      }
      return h("div", { style: "display:flex;flex-direction:column;gap:3px" }, list.map((x) =>
        h("div", { style: "display:flex;align-items:center;gap:6px" }, [
          h(NText, { depth: 3, style: "font-size:11px;width:56px" }, { default: () => windowLabel(x.k) }),
          h(NProgress, {
            type: "line", percentage: Math.min(100, Math.round((x.w.utilization ?? 0) * 100)),
            height: 6, showIndicator: false, style: "flex:1",
            status: (x.w.utilization ?? 0) >= 0.95 ? "error" : (x.w.utilization ?? 0) >= 0.8 ? "warning" : "success"
          }),
          h(NText, { depth: 3, style: "font-size:11px;width:34px;text-align:right" },
            { default: () => Math.round((x.w.utilization ?? 0) * 100) + "%" })
        ])
      ));
    }
  },
  {
    title: "请求", key: "requestCount", width: 110,
    render: (a) => h(NText, { depth: 2, style: "font-size:12px" }, {
      default: () => a.requestCount + " 次" + (a.errorCount ? " / 错 " + a.errorCount : "")
    })
  },
  {
    title: "凭证", key: "cred", width: 130,
    render: (a) => h(NText, { depth: 3, style: "font-size:11px" }, {
      default: () => (a.kind === "apikey" ? "Console Key" : "到期 " + expireText(a.expiresAt))
    })
  },
  {
    title: "用量时间", key: "usageAt", width: 110,
    render: (a) => h(NText, { depth: 3, style: "font-size:11px" }, { default: () => ago(a.usageAt) })
  },
  {
    title: "操作", key: "act", width: 200, align: "right",
    render: (a) => h(NSpace, { justify: "end", size: "small" }, {
      default: () => [
        h(NButton, {
          size: "tiny", loading: busyIds.value.has(a.id), onClick: () => void doUsage(a)
        }, { default: () => "查用量" }),
        h(NButton, { size: "tiny", onClick: () => void doRefresh(a) }, { default: () => "刷新" }),
        h(NDropdown, {
          trigger: "click", options: moreOptions(a),
          onSelect: (k: string) => onMore(a, k)
        }, { default: () => h(NButton, { size: "tiny", quaternary: true }, { default: () => "⋯" }) })
      ]
    })
  }
];

onMounted(() => {
  void load();
  ticker = setInterval(() => { now.value = Date.now(); }, 1000);
});

onBeforeUnmount(() => {
  if (ticker) clearInterval(ticker);
});
</script>

<template>
  <div class="cg-page-head">
    <span class="cg-page-head__title">号池</span>
    <span class="cg-page-head__sub">{{ rows.length }} 个账号</span>
  </div>

  <n-card size="small">
    <template #header>
      <n-space align="center" :size="8">
        <n-button size="small" type="primary" @click="openAdd">添加账号</n-button>
        <n-button size="small" :loading="batchBusy === 'usage'" @click="usageAll">全部查用量</n-button>
        <n-button size="small" :loading="batchBusy === 'token'" @click="refreshAllTokens">全部刷新凭证</n-button>
        <n-button size="small" quaternary @click="load()">刷新列表</n-button>
      </n-space>
    </template>
    <n-data-table :columns="columns" :data="rows" :loading="loading" :bordered="false" size="small"
      :row-key="(a: Account) => a.id" />
  </n-card>

  <!-- 添加账号 -->
  <n-modal v-model:show="showAdd" preset="card" style="width: 600px;" title="添加账号">
    <n-tabs v-model:value="addTab" type="line">
      <n-tab-pane name="oauth" tab="浏览器授权（订阅号）">
        <n-space vertical size="medium">
          <n-alert type="info" :bordered="false" style="font-size: 12px;">
            点「开始授权」会打开 Anthropic 授权页。登录后地址栏会跳到一个打不开的回调地址，
            把整段地址（或其中的 code）粘到下面即可。
          </n-alert>
          <n-button :loading="addBusy" @click="startOAuth">开始授权</n-button>
          <n-input v-if="oauthUrl" :value="oauthUrl" readonly type="textarea" :autosize="{ minRows: 2, maxRows: 3 }" />
          <n-input v-model:value="oauthCode" placeholder="粘贴回调地址或 code" />
          <n-button type="primary" :loading="addBusy" :disabled="!oauthState" @click="finishOAuth">完成添加</n-button>
        </n-space>
      </n-tab-pane>

      <n-tab-pane name="refresh" tab="粘贴 refresh_token">
        <n-space vertical>
          <n-form label-placement="top">
            <n-form-item label="备注名"><n-input v-model:value="addLabel" placeholder="可留空" /></n-form-item>
            <n-form-item label="refresh_token">
              <n-input v-model:value="addSecret" type="textarea" :autosize="{ minRows: 2, maxRows: 4 }" />
            </n-form-item>
          </n-form>
          <n-button type="primary" :loading="addBusy" @click="addBySecret">添加</n-button>
        </n-space>
      </n-tab-pane>

      <n-tab-pane name="apikey" tab="Console Key">
        <n-space vertical>
          <n-form label-placement="top">
            <n-form-item label="备注名"><n-input v-model:value="addLabel" placeholder="可留空" /></n-form-item>
            <n-form-item label="API Key（sk-ant-api03-...）">
              <n-input v-model:value="addSecret" type="password" show-password-on="click" />
            </n-form-item>
          </n-form>
          <n-button type="primary" :loading="addBusy" @click="addBySecret">添加</n-button>
        </n-space>
      </n-tab-pane>
    </n-tabs>
  </n-modal>

  <!-- 重新授权 -->
  <n-modal v-model:show="showRelogin" preset="card" style="width: 600px;"
    :title="'重新授权：' + (reloginTarget?.label ?? '')">
    <n-space vertical>
      <n-alert type="info" :bordered="false" style="font-size: 12px;">
        授权页已自动打开。登录后把回调地址或 code 粘到下面。
      </n-alert>
      <n-input v-if="reloginUrl" :value="reloginUrl" readonly type="textarea" :autosize="{ minRows: 2, maxRows: 3 }" />
      <n-input v-model:value="reloginCode" placeholder="粘贴回调地址或 code" />
      <n-button type="primary" :loading="reloginBusy" :disabled="!reloginState" @click="finishRelogin">
        完成重新授权
      </n-button>
    </n-space>
  </n-modal>
</template>
