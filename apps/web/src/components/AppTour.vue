<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref } from "vue";
import { useRouter } from "vue-router";
import { NButton } from "naive-ui";
import { useI18n } from "vue-i18n";

import { toast } from "@/ui";

/**
 * 新手引导。
 *
 * 第一次登录自动走一遍；顶栏的「?」可以随时重看。
 *
 * 不用 naive-ui 的 NTour：这个版本（2.45.3）还没有 tour 组件，只有 back-top。
 *
 * 遮罩用**四块矩形**拼，而不是一个全屏层 + clip-path：
 * clip-path 在个别 WebView 上挖洞会有锯齿，四块矩形只依赖最基础的定位。
 * 目标元素找不到时（比如数据还没加载）不报错，退化成居中气泡，流程照样能走完。
 */
interface Step {
  route?: string;
  sel?: string;
  title: string;
  body: string;
}

const STORAGE_KEY = "cg_tour_done_v1";

const { t } = useI18n();
const router = useRouter();

const open = ref(false);
/** 一路走到最后一步了吗（用来区分「看完」和「跳过」） */
const finishedAll = ref(false);
const index = ref(0);
const rect = ref<DOMRect | null>(null);
const viewport = ref({ w: 0, h: 0 });

const steps = computed<Step[]>(() => [
  { title: t("tour.welcomeTitle"), body: t("tour.welcomeBody") },
  { route: "overview", sel: '[data-tour="overview-throughput"]', title: t("tour.throughputTitle"), body: t("tour.throughputBody") },
  { route: "overview", sel: '[data-tour="overview-trace"]', title: t("tour.traceTitle"), body: t("tour.traceBody") },
  { route: "accounts", sel: '[data-tour="accounts-add"]', title: t("tour.accountsTitle"), body: t("tour.accountsBody") },
  { route: "dispatch", sel: '[data-tour="dispatch-board"]', title: t("tour.dispatchTitle"), body: t("tour.dispatchBody") },
  { route: "request-logs", /* data-table 处在 v-else-if 链里，不能包 div，直接按类定位 */
    sel: ".page .n-data-table", title: t("tour.logsTitle"), body: t("tour.logsBody") },
  { route: "keys", sel: '[data-tour="keys-add"]', title: t("tour.keysTitle"), body: t("tour.keysBody") },
  { route: "settings", sel: '[data-tour="settings-backup"]', title: t("tour.backupTitle"), body: t("tour.backupBody") },
  { title: t("tour.doneTitle"), body: t("tour.doneBody") }
]);

const current = computed(() => steps.value[index.value]);
const isLast = computed(() => index.value === steps.value.length - 1);
const isFirst = computed(() => index.value === 0);

function measure(): void {
  viewport.value = { w: window.innerWidth, h: window.innerHeight };
  const sel = current.value.sel;
  if (!sel) {
    rect.value = null;
    return;
  }
  const el = document.querySelector(sel);
  rect.value = el ? el.getBoundingClientRect() : null;
}

async function goTo(i: number): Promise<void> {
  index.value = Math.max(0, Math.min(steps.value.length - 1, i));
  const route = current.value.route;
  if (route) {
    if (router.currentRoute.value.name !== route) await router.push({ name: route });
    /* 等一帧渲染再量，否则量到的是上一页的位置 */
    await nextTick();
    await new Promise((r) => setTimeout(r, 320));
  }
  measure();
  const el = current.value.sel ? document.querySelector(current.value.sel) : null;
  if (el) {
    /*
     * 滚动要等它**真的停下**再量。
     *
     * 之前用 smooth + 固定 260ms：长页面上滚动动画还没结束就量了坐标，
     * 高亮框和气泡全停在滚动中途的位置，看起来就是「框错了」。
     * 现在先瞬时滚（behavior:auto，不产生动画），再等两帧确认布局稳定。
     */
    el.scrollIntoView({ block: "center", behavior: "auto" });
    await settle();
  }
  measure();
}

/** 等两帧 + 一次 scroll 事件落定；页面若有过渡动画也能被这个覆盖掉 */
async function settle(): Promise<void> {
  await nextTick();
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  await new Promise((r) => setTimeout(r, 60));
  measure();
}

function finish(): void {
  open.value = false;
  try {
    localStorage.setItem(STORAGE_KEY, "1");
  } catch {
    /* 隐私模式下写不了，下次还会弹，可接受 */
  }
  /*
   * 走完了给一句正反馈。这条 toast 只在「真的看完」时出 ——
   * 中途点跳过走的是 skip()，两种语气不该混。
   */
  if (finishedAll.value) toast.success(t("tour.doneToast"));
  finishedAll.value = false;
}

/** 跳过和走完是两回事：跳过不祝贺，只告诉他在哪能重看 */
function skip(): void {
  finishedAll.value = false;
  open.value = false;
  try {
    localStorage.setItem(STORAGE_KEY, "1");
  } catch {
    /* 同上 */
  }
  toast.info(t("tour.skippedToast"));
}

function next(): void {
  if (isLast.value) {
    finishedAll.value = true;
    finish();
  } else void goTo(index.value + 1);
}

/**
 * @param manual 用户主动点「?」触发 —— 只有这种情况才提「重看」，
 *               首次进站自动弹的那次不该说这两个字
 */
function start(manual = false): void {
  index.value = 0;
  finishedAll.value = false;
  open.value = true;
  void goTo(0);
  if (manual) toast.info(t("tour.replayToast"));
}

/* 遮罩四块：上下左右各一块，中间留出目标区域 */
const mask = computed(() => {
  const { w, h } = viewport.value;
  const r = rect.value;
  const pad = 4;
  if (!r) return [{ inset: "0" }, { display: "none" }, { display: "none" }, { display: "none" }];
  const top = Math.max(0, r.top - pad);
  const left = Math.max(0, r.left - pad);
  const bottom = Math.min(h, r.bottom + pad);
  const right = Math.min(w, r.right + pad);
  return [
    { left: "0", top: "0", width: w + "px", height: top + "px" },
    { left: "0", top: bottom + "px", width: w + "px", height: Math.max(0, h - bottom) + "px" },
    { left: "0", top: top + "px", width: left + "px", height: bottom - top + "px" },
    { left: right + "px", top: top + "px", width: Math.max(0, w - right) + "px", height: bottom - top + "px" }
  ];
});

const hole = computed(() => {
  const r = rect.value;
  if (!r) return { display: "none" };
  const pad = 4;
  return { left: r.left - pad + "px", top: r.top - pad + "px", width: r.width + pad * 2 + "px", height: r.height + pad * 2 + "px" };
});

/* 气泡：默认放下方，空间不够放上方；左右夹在视口内 */
const pop = computed(() => {
  const { w, h } = viewport.value;
  const r = rect.value;
  const W = Math.min(360, w - 24);
  if (!r) return { left: (w - W) / 2 + "px", top: Math.max(16, h / 2 - 120) + "px", width: W + "px" };
  const below = r.bottom + 14;
  const H = 180;
  const top = below + H > h ? Math.max(12, r.top - H - 14) : below;
  const left = Math.min(Math.max(12, r.left), Math.max(12, w - W - 12));
  return { left: left + "px", top: top + "px", width: W + "px" };
});

function onStartEvent(): void {
  start(true);
}

function onKey(e: KeyboardEvent): void {
  if (!open.value) return;
  if (e.key === "Escape") finish();
  else if (e.key === "ArrowRight" || e.key === "Enter") next();
  else if (e.key === "ArrowLeft" && !isFirst.value) void goTo(index.value - 1);
}

onMounted(() => {
  window.addEventListener("resize", measure);
  window.addEventListener("keydown", onKey);
  window.addEventListener("cg:start-tour", onStartEvent);
  let done = "1";
  try {
    done = localStorage.getItem(STORAGE_KEY) ?? "";
  } catch {
    return;
  }
  /* 首次进来等概览数据到位再开，避免引导框量到空页面 */
  if (!done) setTimeout(() => start(false), 1200);
});

onUnmounted(() => {
  window.removeEventListener("resize", measure);
  window.removeEventListener("keydown", onKey);
  window.removeEventListener("cg:start-tour", onStartEvent);
});
</script>

<template>
  <teleport to="body">
    <div v-if="open" class="tour-root">
      <div v-for="(m, i) in mask" :key="i" class="tour-mask" :style="m" />
      <div class="tour-hole" :style="hole" />
      <div class="tour-pop" :style="pop" :key="index">
        <div class="tour-bar">
          <div class="tour-bar-fill" :style="{ width: ((index + 1) / steps.length) * 100 + '%' }" />
        </div>
        <div class="tour-step">{{ index + 1 }} / {{ steps.length }}</div>
        <div class="tour-title">{{ current.title }}</div>
        <div class="tour-body">{{ current.body }}</div>
        <div class="tour-actions">
          <n-button size="tiny" quaternary @click="skip">{{ t("tour.skip") }}</n-button>
          <div class="tour-right">
            <n-button v-if="!isFirst" size="tiny" quaternary @click="goTo(index - 1)">{{ t("tour.prev") }}</n-button>
            <n-button size="tiny" type="primary" @click="next">{{ isLast ? t("tour.finish") : t("tour.next") }}</n-button>
          </div>
        </div>
      </div>
    </div>
  </teleport>
</template>
