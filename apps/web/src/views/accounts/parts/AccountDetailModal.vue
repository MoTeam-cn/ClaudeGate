<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { NModal } from "naive-ui";

import { fmtTime, remainingText } from "@/utils/format";
import { usageLabel, usagePct } from "@/utils/usage";
import { useNow } from "@/composables/useNow";
import type { Account } from "../types";

/**
 * 账号详情。
 *
 * 不是表单堆，是一张「体检卡」：左边头像球带状态光环，中间三个关键数，
 * 下面是额度窗口的圆环进度，最后才是原始字段。
 * 入场逐块延迟浮现（.acct-sheet 的子元素统一走 fadeUp），关掉动效偏好时自动静止。
 */
const props = defineProps<{ account: Account | null }>();
const { t } = useI18n();
const now = useNow();
const show = defineModel<boolean>("show", { default: false });

const windows = computed(() => {
  const w = props.account?.usage?.windows ?? {};
  return Object.entries(w).map(([name, v]) => ({ name, ...v }));
});

/** 状态色：可用绿、冷却黄、耗尽红、禁用灰 */
const tone = computed(() => {
  const s = props.account?.status ?? "";
  if (s === "active") return "ok";
  if (s === "cooling") return "warn";
  if (s === "exhausted") return "bad";
  if (s === "disabled") return "off";
  return "bad";
});

const initials = computed(() => (props.account?.label ?? "?").trim().slice(0, 2).toUpperCase());

const metrics = computed(() => {
  const a = props.account;
  if (!a) return [];
  const errRate = a.requestCount > 0 ? Math.round((a.errorCount / a.requestCount) * 100) : 0;
  return [
    { k: t("accounts.detailRequests"), v: String(a.requestCount), hint: "" },
    { k: t("accounts.detailErrors"), v: String(a.errorCount), hint: errRate + "%" },
    {
      k: t("accounts.detailExpires"),
      v: a.expiresAt ? fmtTime(a.expiresAt).slice(5) : "—",
      hint: ""
    }
  ];
});

const fields = computed(() => {
  const a = props.account;
  if (!a) return [];
  return [
    { k: t("accounts.detailEmail"), v: a.email ?? "—", mono: false },
    { k: t("accounts.detailKind"), v: a.kind, mono: false },
    {
      k: t("accounts.detailCooldown"),
      v: a.cooldownUntil ? fmtTime(a.cooldownUntil) + "（" + remainingText(t, a.cooldownUntil, now.value) + "）" : "—",
      mono: false
    },
    {
      k: t("accounts.detailExhausted"),
      v: a.exhaustedUntil ? fmtTime(a.exhaustedUntil) + "（" + remainingText(t, a.exhaustedUntil, now.value) + "）" : "—",
      mono: false
    },
    { k: t("accounts.detailKeyFile"), v: a.apiKeyPreview ?? "—", mono: true },
    { k: t("accounts.detailDevice"), v: a.deviceId ?? "—", mono: true },
    { k: t("accounts.detailLastError"), v: a.lastError ?? "—", mono: true, wide: true }
  ];
});

/** 圆环：半径 26，周长 2πr；进度用 stroke-dashoffset 表示 */
function ringStyle(p: number): Record<string, string> {
  const r = 26;
  const c = 2 * Math.PI * r;
  const pct = Math.max(0, Math.min(100, p));
  return {
    strokeDasharray: c.toFixed(1),
    strokeDashoffset: (c * (1 - pct / 100)).toFixed(1)
  };
}

function pctOf(w: { name: string }): number {
  return usagePct(w as never);
}

/** 用量越高越该盯：60% 以下冷静蓝，60–85 黄，85 以上红 */
function ringTone(p: number): "ok" | "warn" | "bad" {
  if (p >= 85) return "bad";
  if (p >= 60) return "warn";
  return "ok";
}
</script>

<template>
  <n-modal v-model:show="show" :auto-focus="false" transform-origin="center" class="acct-modal">
    <div v-if="account" class="acct-sheet">
      <div class="acct-topline" />
      <button class="acct-close" :aria-label="t('common.cancel')" @click="show = false">✕</button>

      <div class="acct-hero">
        <div class="acct-orb" :class="'tone-' + tone">
          <span class="acct-orb-ring" />
          <span class="acct-orb-core">{{ initials }}</span>
        </div>
        <div class="acct-hero-main">
          <div class="acct-name">{{ account.label }}</div>
          <div class="acct-sub mono">{{ account.email ?? account.id }}</div>
          <div class="acct-tags">
            <span class="acct-chip" :class="'tone-' + tone">{{ account.status }}</span>
            <span class="acct-chip">{{ account.kind }}</span>
            <span v-if="account.deviceIdShared" class="acct-chip tone-warn">
              {{ t("accounts.sharedDevice") }}
            </span>
          </div>
        </div>
      </div>

      <div class="acct-metrics">
        <div v-for="m in metrics" :key="m.k" class="acct-metric">
          <div class="acct-metric-v">{{ m.v }}</div>
          <div class="acct-metric-k">{{ m.k }}<span v-if="m.hint" class="acct-metric-h">{{ m.hint }}</span></div>
        </div>
      </div>

      <div v-if="windows.length" class="acct-windows">
        <div v-for="w in windows" :key="w.name" class="acct-win">
          <svg viewBox="0 0 64 64" class="acct-ring">
            <circle cx="32" cy="32" r="26" class="ring-bg" />
            <circle
              cx="32" cy="32" r="26"
              class="ring-fg"
              :class="'ring-' + ringTone(pctOf(w))"
              :style="ringStyle(pctOf(w))"
            />
          </svg>
          <div class="acct-win-txt">
            <div class="acct-win-name">{{ usageLabel(w.name, w) }}</div>
            <div class="acct-win-pct">{{ pctOf(w) }}%</div>
            <div class="acct-win-reset dim">{{ w.resetsAt ? fmtTime(w.resetsAt * 1000) : "—" }}</div>
          </div>
        </div>
      </div>
      <div v-else class="acct-empty dim">{{ t("accounts.detailNoWindows") }}</div>

      <div class="acct-grid">
        <div v-for="f in fields" :key="f.k" class="acct-field" :class="{ wide: f.wide }">
          <div class="acct-field-k">{{ f.k }}</div>
          <div class="acct-field-v" :class="{ mono: f.mono }">{{ f.v }}</div>
        </div>
      </div>
    </div>
  </n-modal>
</template>
