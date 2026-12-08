<script setup lang="ts">
import { computed, h, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import {
  NAlert, NButton, NCard, NDataTable, NInput, NInputNumber, NSelect, NSwitch, NTag
} from "naive-ui";
import type { DataTableColumns } from "naive-ui";

import { del, get, post } from "@/api/client";
import { useAction, useAsync } from "@/composables/useAsync";
import { toast } from "@/ui";
import { fmtTime } from "@/utils/format";

/**
 * 告警。
 *
 * 两栏：规则（什么情况下喊我）+ 事件流（什么时候喊过、恢复了没有）。
 * 通道配置放在规则下面 —— 只有一个 webhook 输入框，不需要单独的页面。
 */
interface Rule {
  id: string;
  kind: string;
  enabled: boolean;
  threshold: number;
  windowSec: number;
  cooldownSec: number;
  channelId: string | null;
}
interface Channel {
  id: string;
  url: string;
  enabled: boolean;
}
interface Event {
  id: string;
  kind: string;
  firedAt: number;
  resolvedAt: number | null;
  notified: boolean;
  notifyError: string | null;
  payload: string | null;
}

const { t } = useI18n();
const { isBusy, exec } = useAction();

const { data, run } = useAsync(() =>
  get<{ rules: Rule[]; channels: Channel[]; labels: Record<string, string>; state: { enabled: boolean; open: number; fired24h: number; lastRunAt: number | null } }>(
    "/alerts/rules"
  )
);
const { data: evData, run: runEvents } = useAsync(() => get<{ events: Event[]; labels: Record<string, string> }>("/alerts/events?limit=100"));

const rules = computed(() => data.value?.rules ?? []);
/* 后端给的 labels 是中文（服务端无 i18n 上下文），前端优先按 kind 翻译 */
const KIND_KEY = (kind: string): string => "alerts.rule_" + kind;
function ruleText(kind: string): string {
  const key = KIND_KEY(kind);
  const translated = t(key);
  return translated === key ? (labels.value[kind] ?? kind) : translated;
}
const labels = computed(() => data.value?.labels ?? {});
const state = computed(() => data.value?.state ?? null);
const channels = computed(() => data.value?.channels ?? []);
const events = computed(() => evData.value?.events ?? []);

const newUrl = ref("");
const channelOptions = computed(() =>
  [{ label: t("alerts.noChannel"), value: "" }, ...channels.value.map((c) => ({ label: c.url.slice(0, 42), value: c.id }))]
);

async function toggle(r: Rule, v: boolean): Promise<void> {
  await post("/alerts/rules", { ...r, enabled: v });
  await run({ silent: true });
}

async function setNum(r: Rule, key: "threshold" | "windowSec" | "cooldownSec", v: number | null): Promise<void> {
  if (typeof v !== "number") return;
  await post("/alerts/rules", { ...r, [key]: v });
  await run({ silent: true });
}

async function setChannel(r: Rule, id: string | null): Promise<void> {
  await post("/alerts/rules", { ...r, channelId: id || null });
  await run({ silent: true });
}

async function addChannel(): Promise<void> {
  if (!newUrl.value.trim()) return;
  await post("/alerts/channels", { url: newUrl.value.trim() });
  newUrl.value = "";
  await run({ silent: true });
  toast.success(t("alerts.channelSaved"));
}

async function testChannel(c: Channel): Promise<void> {
  const r = await post<{ ok: boolean; error: string | null }>("/alerts/test", { channelId: c.id });
  const res = (r as unknown as { ok: boolean; error: string | null });
  if (res.ok) toast.success(t("alerts.testOk"));
  else toast.error(t("alerts.testFail", { e: res.error ?? "?" }));
}

async function removeChannel(c: Channel): Promise<void> {
  await del("/alerts/channels/" + c.id);
  await run({ silent: true });
}

async function checkNow(): Promise<void> {
  const r = await exec("alerts:check", () => post<{ fired: number }>("/alerts/check", {}), { success: "alerts.checked" });
  if (r.ok) {
    await run({ silent: true });
    await runEvents({ silent: true });
  }
}

const ruleColumns = computed<DataTableColumns<Rule>>(() => [
  { title: t("alerts.colRule"), key: "kind", minWidth: 180, render: (r) => ruleText(r.kind) },
  {
    title: t("alerts.colThreshold"),
    key: "threshold",
    width: 130,
    render: (r) =>
      h(NInputNumber, {
        value: r.threshold,
        size: "tiny",
        min: 0,
        onUpdateValue: (v) => void setNum(r, "threshold", v as number)
      })
  },
  {
    title: t("alerts.colWindow"),
    key: "windowSec",
    width: 130,
    render: (r) =>
      h(NInputNumber, {
        value: r.windowSec,
        size: "tiny",
        min: 0,
        step: 60,
        onUpdateValue: (v) => void setNum(r, "windowSec", v as number)
      })
  },
  {
    title: t("alerts.colChannel"),
    key: "channelId",
    width: 190,
    render: (r) =>
      h(NSelect, {
        value: r.channelId ?? "",
        size: "tiny",
        options: channelOptions.value,
        onUpdateValue: (v) => void setChannel(r, v as string)
      })
  },
  {
    title: t("alerts.colEnabled"),
    key: "enabled",
    width: 90,
    render: (r) => h(NSwitch, { value: r.enabled, size: "small", onUpdateValue: (v) => void toggle(r, v as boolean) })
  }
]);

const eventColumns = computed<DataTableColumns<Event>>(() => [
  { title: t("alerts.colTime"), key: "firedAt", width: 170, render: (e) => fmtTime(e.firedAt * 1000, true) },
  { title: t("alerts.colRule"), key: "kind", minWidth: 160, render: (e) => ruleText(e.kind) },
  {
    title: t("alerts.colState"),
    key: "state",
    width: 110,
    render: (e) =>
      e.resolvedAt
        ? h(NTag, { size: "tiny", bordered: false, type: "success" }, { default: () => t("alerts.resolved") })
        : h(NTag, { size: "tiny", bordered: false, type: "error" }, { default: () => t("alerts.active") })
  },
  {
    title: t("alerts.colDetail"),
    key: "payload",
    render: (e) => (e.payload ?? "").slice(0, 120)
  }
]);

onMounted(() => {
  void run();
  void runEvents({ silent: true });
});
</script>

<template>
  <div class="page">
    <div class="row" style="justify-content: space-between; flex-wrap: wrap; gap: 8px">
      <div class="row" style="gap: 8px; align-items: center">
        <n-tag v-if="state" size="small" :bordered="false" :type="state.enabled ? 'success' : 'default'">
          {{ state.enabled ? t("alerts.on") : t("alerts.off") }}
        </n-tag>
        <span v-if="state" class="cell-sub">
          {{ t("alerts.openCount", { n: state.open }) }} · {{ t("alerts.dayCount", { n: state.fired24h }) }}
        </span>
      </div>
      <n-button size="small" :loading="isBusy('alerts:check')" @click="checkNow">{{ t("alerts.checkNow") }}</n-button>
    </div>

    <n-alert v-if="state && !state.enabled" type="info" :bordered="false">
      {{ t("alerts.disabledHint") }}
    </n-alert>

    <n-card size="small" :title="t('alerts.rulesTitle')">
      <n-data-table
        :columns="ruleColumns"
        :data="rules"
        :row-key="(r) => r.id"
        :bordered="false"
        size="small"
        :scroll-x="760"
      />

      <div class="alerts-channel">
        <span class="dim" style="font-size: 12.5px">{{ t("alerts.channelTitle") }}</span>
        <div class="row" style="gap: 8px; margin-top: 6px; flex-wrap: wrap">
          <n-input v-model:value="newUrl" size="small" :placeholder="t('alerts.channelHint')" style="max-width: 420px" />
          <n-button size="small" secondary @click="addChannel">{{ t("alerts.channelAdd") }}</n-button>
        </div>
        <div v-for="c in channels" :key="c.id" class="alerts-ch-row">
          <span class="mono dim" style="font-size: 12px">{{ c.url }}</span>
          <n-button size="tiny" quaternary @click="testChannel(c)">{{ t("alerts.channelTest") }}</n-button>
          <n-button size="tiny" quaternary type="error" @click="removeChannel(c)">{{ t("common.delete") }}</n-button>
        </div>
      </div>
    </n-card>

    <n-card size="small" :title="t('alerts.eventsTitle')">
      <n-data-table
        :columns="eventColumns"
        :data="events"
        :row-key="(e) => e.id"
        :bordered="false"
        size="small"
        :scroll-x="620"
      />
    </n-card>
  </div>
</template>
