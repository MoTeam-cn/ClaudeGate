<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import {
  NAlert, NButton, NDataTable, NFormItem, NInput, NSelect,
  NSkeleton, NSpace, NTag
} from "naive-ui";
import { dialogBox } from "@/ui";
import { useAction, useAsync } from "@/composables/useAsync";
import { get, post } from "@/api/client";

const emit = defineEmits<{ done: [] }>();
const { t } = useI18n();
const { isBusy, exec } = useAction();
const dialog = dialogBox.api;

/* ---------- 出口检测 ---------- */
interface Probe {
  ok: boolean;
  ip: string | null;
  /** Cloudflare 判定的地区 / 边缘机房 / TLS —— 这就是 Anthropic 实际看到的 */
  loc: string | null;
  colo: string | null;
  tls: string | null;
  warp: string | null;
  error: string | null;
  ms: number;
}
interface Egress {
  proxyConfigured: boolean;
  proxy: string | null;
  proxyIgnored: boolean;
  conclusive: boolean;
  /** ok / warn / fatal / unknown */
  verdict: string;
  /** 逐条风险 */
  issues: string[];
  summary: string;
  url: string;
  direct: Probe;
  proxied: Probe;
}
const egress = ref<Egress | null>(null);

/** 出口判定 → 徽标样式与文案（跟「检查更新」那套一致：一眼看出好坏） */
const egressVerdict = computed(() => {
  const v = egress.value?.verdict ?? "unknown";
  if (v === "ok") return { type: "success" as const, text: t("settings.egressOk") };
  if (v === "warn") return { type: "warning" as const, text: t("settings.egressWarn") };
  if (v === "fatal") return { type: "error" as const, text: t("settings.egressFatal") };
  return { type: "default" as const, text: t("settings.egressUnknown") };
});

/** Anthropic 侧看到的出口，一行说清：IP · 地区 · 机房 · TLS */
const egressWhere = computed(() => {
  const p = egress.value?.proxied;
  if (!p?.ip) return t("settings.egressNoData");
  return [p.ip, p.loc, p.colo, p.tls].filter(Boolean).join(" · ");
});


async function runEgress(): Promise<void> {
  const r = await exec("egress", () => post<Egress>("/net/ipcheck"));
  if (r.ok && r.value) egress.value = r.value;
}
</script>

<template>
<!-- 出口检测 -->
        <n-collapse-item :title="t('settings.egressTitle')" name="egress">
          <template #header-extra>
            <n-tag size="tiny" :bordered="false">{{ t("settings.hotReadonly") }}</n-tag>
          </template>
          <n-space vertical :size="12">
            <div class="row">
              <n-button size="small" :loading="isBusy('egress')" @click="runEgress">{{ t("settings.egressRun") }}</n-button>
              <span class="dim" style="font-size: 12px">{{ t("settings.egressHint") }}</span>
            </div>
            <!-- 照「检查更新」的样子：状态徽标打头，一行说清上游看到的出口，风险逐条列 -->
            <template v-if="egress">
              <div class="egress-head">
                <n-tag size="small" :bordered="false" :type="egressVerdict.type">{{ egressVerdict.text }}</n-tag>
                <span class="mono egress-where">{{ egressWhere }}</span>
                <div class="spacer" />
                <n-button size="tiny" quaternary :loading="isBusy('egress')" @click="runEgress">
                  {{ t("settings.egressRun") }}
                </n-button>
              </div>
              <div class="egress-meta">
                <span class="dim">{{ t("settings.egressVia") }}</span>
                <span class="mono">{{ egress.proxy ?? t("settings.egressNone") }}</span>
                <span class="dim">·</span>
                <span class="dim">{{ t("settings.egressDirect") }}</span>
                <span class="mono">{{ egress.direct?.ip ?? t("settings.egressNoData") }}</span>
              </div>
              <n-alert v-if="egress.issues && egress.issues.length" type="warning" :bordered="false">
                <div v-for="(it, i) in egress.issues" :key="i">{{ it }}</div>
              </n-alert>
              <div class="dim" style="font-size: 12px">{{ egress.summary }}</div>
            </template>
            <n-skeleton v-else-if="isBusy('egress')" text :repeat="3" />
          </n-space>
        </n-collapse-item>
</template>
