<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { NButton, NCard, NInput, NSelect, NTag, NTooltip } from "naive-ui";

import { get, post } from "@/api/client";
import StatusTag from "@/components/StatusTag.vue";
import { toast } from "@/ui";
import { useStickyDrag } from "./use-sticky-drag";

/**
 * 会话粘性调度板。
 *
 * 默认调度是全自动的：一个会话认准一个号，静默 30 分钟就散。但排查问题时
 * 你常常想知道「这个会话现在到底打在谁身上」，或者想把它挪开。
 *
 * 三种改法，对应三种人的习惯：
 *   1. 拖箭头 —— 直观，看得见结果
 *   2. 下拉框 —— 快，不用瞄准
 *   3. 手输 —— 会话太多、想按 key 精确指定时
 *
 * 钉住的关系落 settings，重启不丢；钉住的号临时不健康时不会被悄悄解绑。
 */
interface Entry {
  sessionKey: string;
  label: string;
  source: "session" | "key" | "anon";
  accountId: string | null;
  accountLabel: string | null;
  since: number;
  at: number;
  pinned: boolean;
}
interface AccountBrief {
  id: string;
  label: string;
  plan: string | null;
  status: string;
  kind: string;
}

const { t } = useI18n();

const entries = ref<Entry[]>([]);
const accounts = ref<AccountBrief[]>([]);
const strategy = ref("");
const busy = ref<string | null>(null);
const manualKey = ref("");
const flashKey = ref<string | null>(null);

/* 连线与拖拽交给 composable —— 那一坨是命令式代码，塞在组件里读不下去 */
const { box, paths, dragFrom, dragTo, dragPath, setSessionEl, setAccountEl, startDrag, finishDrag, mount, redraw } =
  useStickyDrag(entries);

const accountOptions = computed(() => accounts.value.map((a) => ({ label: a.label, value: a.id })));

/** 会话名：后端只存 id（不带语言），前缀在这里补；旧数据里已带「会话 」的去掉再补 */
function displayLabel(e: { label: string; source: string }): string {
  if (e.source !== "session") return e.label || t("sticky.sourceAnon");
  const id = e.label.replace(/^会话\s*/, "");
  return t("sticky.sessionLabel", { id });
}

/** 来源枚举上屏前翻成人话：session / key / anon */
function sourceText(s: string): string {
  if (s === "session") return t("sticky.sourceSession");
  if (s === "key") return t("sticky.sourceKey");
  return t("sticky.sourceAnon");
}

async function load(silent = false): Promise<void> {
  try {
    const r = await get<{ entries: Entry[]; accounts: AccountBrief[]; strategy: string }>("/scheduler/sticky");
    const d = r as unknown as { entries: Entry[]; accounts: AccountBrief[]; strategy: string };
    entries.value = d.entries ?? [];
    accounts.value = d.accounts ?? [];
    strategy.value = d.strategy ?? "";
    if (!silent) await redraw();
  } catch {
    /* 调度板是辅助视图，取不到就保持上一帧 */
  }
}

async function doPin(e: Entry, accountId: string): Promise<void> {
  if (!accountId || accountId === e.accountId) return;
  busy.value = e.sessionKey;
  try {
    await post("/scheduler/sticky/pin", { sessionKey: e.sessionKey, accountId, label: e.label });
    await load();
    const acct = accounts.value.find((a) => a.id === accountId)?.label ?? "";
    toast.success(t("sticky.pinned", { name: displayLabel(e), acct }));
  } finally {
    busy.value = null;
  }
}

async function unlock(e: Entry): Promise<void> {
  busy.value = e.sessionKey;
  try {
    await post("/scheduler/sticky/unpin", { sessionKey: e.sessionKey });
    await load();
  } finally {
    busy.value = null;
  }
}

async function unlockAll(): Promise<void> {
  await post("/scheduler/sticky/unpin-all", {});
  await load();
  toast.success(t("sticky.allReleased"));
}

/* 拖拽：按下时记起点，松手时看落点命中哪个账号 */
function beginDrag(e: Entry, ev: PointerEvent): void {
  startDrag(e.sessionKey, ev);
  window.addEventListener(
    "pointerup",
    (up: PointerEvent) => {
      const target = finishDrag(up);
      if (target) void doPin(e, target);
    },
    { once: true }
  );
}

/*
 * 查找：会话多的时候按 key 前缀或名字定位到那一行并高亮。
 * 这里**不改绑定** —— 用户只说了「我找这个会话」，没说「绑到第一个号上」。
 * 改绑走下拉框或拖拽，两个动作不该被合并。
 */
function applyManual(): void {
  const raw = manualKey.value.trim();
  if (!raw) return;
  const hit = entries.value.find((x) => x.sessionKey === raw || x.sessionKey.startsWith(raw) || x.label === raw);
  if (!hit) {
    toast.error(t("sticky.manualNotFound"));
    return;
  }
  flashKey.value = hit.sessionKey;
  document.querySelector('[data-sticky-row="' + hit.sessionKey + '"]')?.scrollIntoView({ block: "nearest" });
  setTimeout(() => {
    if (flashKey.value === hit.sessionKey) flashKey.value = null;
  }, 1800);
}

let timer: ReturnType<typeof setInterval> | null = null;

onMounted(async () => {
  await load();
  mount(box.value);
  timer = setInterval(() => void load(true), 5000);
});

onBeforeUnmount(() => {
  if (timer) clearInterval(timer);
});
</script>

<template>
  <n-card size="small">
    <template #header>
      <div class="row" style="gap: 8px; align-items: center; flex-wrap: wrap">
        <span>{{ t("sticky.title") }}</span>
        <n-tag size="tiny" :bordered="false">{{ strategy === "balanced" ? t("sticky.balanced") : t("sticky.sticky") }}</n-tag>
        <span class="dim" style="font-size: 11.5px">{{ t("sticky.hint") }}</span>
      </div>
    </template>
    <template #header-extra>
      <n-button size="tiny" quaternary @click="unlockAll">{{ t("sticky.releaseAll") }}</n-button>
    </template>

    <div ref="box" class="sticky-board">
      <svg class="sticky-lines" aria-hidden="true">
        <path
          v-for="p in paths"
          :key="p.key"
          :d="p.d"
          :class="['sticky-line', { pinned: p.pinned }]"
        />
        <path v-if="dragFrom && dragTo" :d="dragPath(dragFrom.at, dragTo)" class="sticky-drag-line" />
      </svg>

      <div class="sticky-col sticky-sessions">
        <div class="sticky-col-head">{{ t("sticky.colSession") }}</div>
        <div
          v-for="e in entries"
          :key="e.sessionKey"
          :ref="(el) => setSessionEl(e.sessionKey, el)"
          :data-sticky-row="e.sessionKey"
          class="sticky-row"
          :class="{ pinned: e.pinned, flash: flashKey === e.sessionKey }"
        >
          <div class="sticky-row-main">
            <div class="sticky-row-label">
              {{ displayLabel(e) }}
              <n-tag v-if="e.pinned" size="tiny" :bordered="false" type="success">{{ t("sticky.pinnedTag") }}</n-tag>
            </div>
            <div class="sticky-row-sub mono">{{ e.sessionKey.slice(0, 10) }}… · {{ sourceText(e.source) }}</div>
          </div>
          <n-select
            :value="e.accountId ?? ''"
            :options="accountOptions"
            size="tiny"
            style="width: 132px; flex: 0 0 132px"
            :loading="busy === e.sessionKey"
            @update:value="(v) => doPin(e, v as string)"
          />
          <n-button v-if="e.pinned" size="tiny" quaternary @click="unlock(e)">{{ t("sticky.release") }}</n-button>
          <n-tooltip trigger="hover">
            <template #trigger>
              <span class="sticky-dot" @pointerdown.prevent="beginDrag(e, $event)" />
            </template>
            {{ t("sticky.dragTip") }}
          </n-tooltip>
        </div>
        <div v-if="!entries.length" class="dim" style="font-size: 12px; padding: 6px 2px">
          {{ t("sticky.empty") }}
        </div>

        <div class="sticky-manual">
          <n-input v-model:value="manualKey" size="tiny" :placeholder="t('sticky.manualHint')" />
          <n-button size="tiny" secondary @click="applyManual">{{ t("sticky.manualGo") }}</n-button>
        </div>
      </div>

      <div class="sticky-col sticky-accounts">
        <div class="sticky-col-head">{{ t("sticky.colAccount") }}</div>
        <div
          v-for="a in accounts"
          :key="a.id"
          :ref="(el) => setAccountEl(a.id, el)"
          :data-sticky-acct="a.id"
          class="sticky-acct"
          :class="{ off: a.status !== 'active' }"
        >
          <span class="sticky-acct-label">{{ a.label }}</span>
          <status-tag :status="a.status" size="tiny" />
        </div>
      </div>
    </div>
  </n-card>
</template>
