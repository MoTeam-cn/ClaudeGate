<script setup lang="ts">
import { computed, h, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { NAlert, NButton, NCard, NDataTable, NProgress, NRadioGroup, NRadioButton, NSpace, NTag } from "naive-ui";
import type { DataTableColumns } from "naive-ui";

import { get, post } from "@/api/client";
import { useAction, useAsync } from "@/composables/useAsync";
import { fmtTime } from "@/utils/format";

/**
 * 风控信号。
 *
 * 请求日志回答「有哪些失败」，这一页回答「什么时候开始不对、谁先不对」。
 * 三块：失败分布（按小时堆叠）、异常账号（24h vs 前 24h）、风控时间线。
 */
interface Bucket {
  key: string;
  label: string;
  total: number;
  r429: number;
  r403: number;
  r5xx: number;
  other: number;
}
interface Anomaly {
  accountId: string | null;
  label: string;
  recent: number;
  recentErrors: number;
  before: number;
  beforeErrors: number;
  delta: number;
  recentRate: number;
}
interface TLEvent {
  at: number;
  kind: string;
  label: string;
  count: number;
  detail: string;
}

interface AuthBlockView {
  ip: string;
  until: number;
  retryAfterSec: number;
  failures: number;
  strikes: number;
}
interface AuthData {
  enabled: boolean;
  blocked: AuthBlockView[];
  globalUntil: number;
  globalRetryAfterSec: number;
  windowFailures: number;
  blockedHits: number;
  blockedTotal: number;
  lastBlockedAt: number;
  config: {
    enabled: boolean;
    maxFails: number;
    windowSec: number;
    blockSec: number;
    maxBlockSec: number;
    globalFails: number;
    globalWindowSec: number;
    globalBlockSec: number;
  };
  offenders: Array<{ ip: string; count: number }>;
}

const { t } = useI18n();
const groupBy = ref<"hour" | "account" | "model">("hour");
const { exec, isBusy } = useAction();

/* 认证风控：封禁名单 + 24h 认证失败 Top IP */
const { data: authData, run: runAuth } = useAsync(() => get<AuthData>("/security/auth"));
const auth = computed(() => authData.value);
const offenderTotal = computed(() => (auth.value?.offenders ?? []).reduce((n, o) => n + o.count, 0));

async function unblock(ip: string): Promise<void> {
  const r = await exec("unblock:" + ip, () => post("/security/auth/unblock", { ip }), { success: "signals.authUnblocked" });
  if (r.ok) await runAuth({ silent: true });
}
async function unblockAll(): Promise<void> {
  const r = await exec("unblockAll", () => post("/security/auth/unblock", { all: true }), { success: "signals.authUnblockedAll" });
  if (r.ok) await runAuth({ silent: true });
}

const blockColumns = computed<DataTableColumns<AuthBlockView>>(() => [
  { title: "IP", key: "ip", minWidth: 130, render: (b) => h("span", { class: "mono" }, b.ip) },
  {
    title: t("signals.authColFailures"),
    key: "failures",
    width: 100,
    render: (b) => h("span", { class: "num" }, String(b.failures))
  },
  {
    title: t("signals.authColStrikes"),
    key: "strikes",
    width: 90,
    render: (b) => h(NTag, { size: "tiny", bordered: false, type: b.strikes > 1 ? "error" : "warning" }, { default: () => "×" + b.strikes })
  },
  {
    title: t("signals.authColRemaining"),
    key: "retryAfterSec",
    width: 110,
    render: (b) => h("span", { class: "num" }, t("signals.authSeconds", { n: b.retryAfterSec }))
  },
  {
    title: "",
    key: "act",
    width: 80,
    render: (b) =>
      h(NButton, { size: "tiny", quaternary: true, loading: isBusy("unblock:" + b.ip), onClick: () => void unblock(b.ip) }, {
        default: () => t("signals.authUnblock")
      })
  }
]);

const { data, run } = useAsync(() =>
  get<{ buckets: Bucket[] }>("/signals/failures?groupBy=" + groupBy.value)
);
const { data: anomData, run: runAnom } = useAsync(() => get<{ rows: Anomaly[] }>("/signals/anomalies"));
const { data: tlData, run: runTl } = useAsync(() => get<{ events: TLEvent[] }>("/signals/timeline"));

const buckets = computed(() => data.value?.buckets ?? []);
const anomalies = computed(() => anomData.value?.rows ?? []);
const events = computed(() => tlData.value?.events ?? []);

const maxTotal = computed(() => Math.max(1, ...buckets.value.map((b) => b.total)));

/** 时间线上只需要「日 时:分」，年份写出来只会把列撑爆 */
function shortWhen(ts: number): string {
  return fmtTime(ts, false).slice(5);
}

function switchGroup(v: "hour" | "account" | "model"): void {
  groupBy.value = v;
  void run({ silent: true });
}

const anomalyColumns = computed<DataTableColumns<Anomaly>>(() => [
  { title: t("signals.colAccount"), key: "label", minWidth: 180 },
  {
    title: t("signals.colRate"),
    key: "recentRate",
    /* 进度条给固定宽、数字 nowrap —— 否则窄列会把「0%」挤成两行 */
    width: 170,
    render: (a) =>
      h("div", { style: "display:flex;align-items:center;gap:8px;flex-wrap:nowrap" }, [
        h("div", { style: "flex:0 0 84px;width:84px" }, [
          h(NProgress, {
            type: "line",
            percentage: Math.round(a.recentRate * 100),
            height: 6,
            showIndicator: false,
            status: a.recentRate > 0.5 ? "error" : a.recentRate > 0.1 ? "warning" : "success"
          })
        ]),
        h("span", { class: "num", style: "font-size:12px;white-space:nowrap" }, Math.round(a.recentRate * 100) + "%")
      ])
  },
  {
    title: t("signals.colRecent"),
    key: "recent",
    width: 130,
    render: (a) => h("span", { class: "num", style: "white-space:nowrap" }, a.recentErrors + " / " + a.recent)
  },
  {
    title: t("signals.colBefore"),
    key: "before",
    width: 130,
    render: (a) => h("span", { class: "num", style: "white-space:nowrap" }, a.beforeErrors + " / " + a.before)
  },
  {
    title: t("signals.colDelta"),
    key: "delta",
    width: 110,
    render: (a) =>
      h(NTag, { size: "tiny", bordered: false, type: a.delta > 0.5 ? "error" : "default" }, {
        default: () => (a.delta > 0 ? "+" : "") + Math.round(a.delta * 100) + "%"
      })
  }
]);

onMounted(() => {
  void run();
  void runAnom({ silent: true });
  void runTl({ silent: true });
  void runAuth({ silent: true });
});
</script>

<template>
  <div class="page">
    <div class="row" style="justify-content: space-between; flex-wrap: wrap; gap: 10px">
      <span class="dim" style="font-size: 12.5px">{{ t("signals.hint") }}</span>
      <n-radio-group :value="groupBy" size="small" @update:value="switchGroup">
        <n-radio-button value="hour">{{ t("signals.byHour") }}</n-radio-button>
        <n-radio-button value="account">{{ t("signals.byAccount") }}</n-radio-button>
        <n-radio-button value="model">{{ t("signals.byModel") }}</n-radio-button>
      </n-radio-group>
    </div>

    <n-card size="small" :title="t('signals.authTitle')">
      <template #header-extra>
        <n-space :size="8" align="center">
          <n-tag v-if="auth" size="tiny" :bordered="false" :type="auth.enabled ? 'success' : 'default'">
            {{ auth.enabled ? t("common.enabled") : t("common.disabled") }}
          </n-tag>
          <n-button size="tiny" quaternary @click="runAuth()">{{ t("common.refresh") }}</n-button>
        </n-space>
      </template>

      <template v-if="auth">
        <div class="dim" style="font-size: 12.5px">
          {{
            t("signals.authRule", {
              n: auth.config.maxFails,
              w: auth.config.windowSec,
              b: auth.config.blockSec,
              max: Math.round(auth.config.maxBlockSec / 3600),
              gn: auth.config.globalFails,
              gw: auth.config.globalWindowSec
            })
          }}
        </div>

        <div class="row" style="gap: 22px; margin: 10px 0; flex-wrap: wrap">
          <div>
            <div class="field-label">{{ t("signals.authBlockedNow") }}</div>
            <span class="num">{{ auth.blocked.length }}</span>
          </div>
          <div>
            <div class="field-label">{{ t("signals.authBlockedHits") }}</div>
            <span class="num">{{ auth.blockedHits }}</span>
          </div>
          <div>
            <div class="field-label">{{ t("signals.authFail24h") }}</div>
            <span class="num">{{ offenderTotal }}</span>
          </div>
        </div>

        <n-alert v-if="auth.globalUntil > 0" type="error" :bordered="false" style="margin-bottom: 8px">
          {{ t("signals.authGlobalOn", { n: auth.globalRetryAfterSec }) }}
        </n-alert>

        <template v-if="auth.blocked.length">
          <n-data-table
            :columns="blockColumns"
            :data="auth.blocked"
            :row-key="(b) => b.ip"
            size="small"
            :bordered="false"
            :scroll-x="560"
          />
          <div style="margin-top: 8px">
            <n-button size="tiny" secondary type="warning" :loading="isBusy('unblockAll')" @click="unblockAll">
              {{ t("signals.authUnblockAll") }}
            </n-button>
          </div>
        </template>
        <div v-else class="dim" style="font-size: 12.5px">{{ t("signals.authNoBlocked") }}</div>

        <template v-if="auth.offenders.length">
          <div class="field-label" style="margin-top: 12px">{{ t("signals.authOffenders") }}</div>
          <div class="row" style="gap: 8px; flex-wrap: wrap">
            <n-tag v-for="o in auth.offenders" :key="o.ip" size="small" :bordered="false" type="warning">
              {{ o.ip }} × {{ o.count }}
            </n-tag>
          </div>
        </template>
      </template>
    </n-card>

    <n-card size="small" :title="t('signals.failureTitle')">
      <div v-if="buckets.length" class="sig-rows">
        <div v-for="b in buckets" :key="b.key" class="sig-row">
          <span class="sig-row-label mono">{{ b.label }}</span>
          <div class="sig-row-track">
            <i class="s429" :style="{ width: (b.r429 / maxTotal) * 100 + '%' }" />
            <i class="s403" :style="{ width: (b.r403 / maxTotal) * 100 + '%' }" />
            <i class="s5xx" :style="{ width: (b.r5xx / maxTotal) * 100 + '%' }" />
            <i class="sOther" :style="{ width: (b.other / maxTotal) * 100 + '%' }" />
          </div>
          <span class="sig-row-num num dim">{{ b.total }}</span>
        </div>
      </div>
      <div v-else class="dim" style="font-size: 12.5px">{{ t("signals.empty") }}</div>

      <div class="sig-legend">
        <span><i class="s429" />429</span>
        <span><i class="s403" />403</span>
        <span><i class="s5xx" />5xx</span>
        <span><i class="sOther" />{{ t("signals.other") }}</span>
      </div>
    </n-card>

    <n-card size="small" :title="t('signals.anomalyTitle')">
      <n-data-table
        :columns="anomalyColumns"
        :data="anomalies"
        :row-key="(a) => a.accountId ?? a.label"
        :bordered="false"
        size="small"
        :scroll-x="680"
      />
    </n-card>

    <n-card size="small" :title="t('signals.timelineTitle')">
      <div v-if="events.length" class="sig-timeline">
        <div v-for="e in events" :key="e.kind + e.at" class="sig-tl-row">
          <span class="num dim sig-tl-time">{{ shortWhen(e.at) }}</span>
          <n-tag size="tiny" :bordered="false" :type="e.kind === '429' ? 'warning' : e.kind === '403' ? 'error' : 'default'">
            {{ e.kind }}
          </n-tag>
          <span style="font-size: 12.5px">{{ e.count }} {{ t("signals.times") }}</span>
          <span class="dim" style="font-size: 12px">{{ e.detail }}</span>
        </div>
      </div>
      <div v-else class="dim" style="font-size: 12.5px">{{ t("signals.empty") }}</div>
    </n-card>
  </div>
</template>
