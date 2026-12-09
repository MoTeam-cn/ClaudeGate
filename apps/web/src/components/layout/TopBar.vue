<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { NButton, NDropdown, NIcon, NMenu, NSpin, NTag, NTooltip } from "naive-ui";
import { MenuOutline } from "@vicons/ionicons5";

import claudeIcon from "@/assets/claude.svg";
import UpdateNotesModal from "@/components/UpdateNotesModal.vue";
import { NAV } from "@/navigation";
import { useNetActivity } from "@/composables/useNetActivity";
import { useUpdateCheck } from "@/composables/useUpdateCheck";
import { useAppLocale } from "@/i18n";
import type { LocaleCode } from "@/i18n";

/**
 * 顶栏。结构与 codex-gateway 的 AppHeader 一致：
 * 一行「品牌 + 全局状态 + 语言/退出」，一行横排导航，整体 sticky。
 */
const props = defineProps<{
  authed: boolean;
  isMobile: boolean;
  current: string;
  version: string;
  pool: { active: number; total: number } | null;
}>();

const emit = defineEmits<{
  (e: "go", key: string): void;
  (e: "menu"): void;
  (e: "logout"): void;
}>();

const { pending, active, label } = useNetActivity();
const { info: updateInfo, hasUpdate, checkForUpdate } = useUpdateCheck();
const { t, locale, setLocale } = useAppLocale();

/** 重看新手引导：直接发事件，不用把状态从 App 一层层传下来 */
function startTour(): void {
  window.dispatchEvent(new CustomEvent("cg:start-tour"));
}

const menuOptions = computed(() => NAV.map((n) => ({ label: t("nav." + n.name), key: n.name })));
/* 顶栏挂一次检查即可：命中 6 小时缓存时不会发请求 */
onMounted(() => {
  if (props.version) void checkForUpdate(props.version);
});
/* 版本号是异步取回来的：等到手了再校一次，否则会用空串/旧值去跟 latest 比 */
watch(
  () => props.version,
  (v) => {
    if (v) void checkForUpdate(v);
  }
);

/**
 * 版本徽标点击 → 面板内弹窗看更新说明（照 codex 的做法）。
 * 不再 window.open 跳到发布页：国内经常打不开，而且说明本来就随 /api/update 取回来了。
 * 弹窗本身抽成了 UpdateNotesModal，设置页「关于」也复用它。
 */
const notesModal = ref<InstanceType<typeof UpdateNotesModal> | null>(null);

function openNotes(): void {
  notesModal.value?.open();
}

const langOptions = [
  { label: "简体中文", key: "zh-CN" },
  { label: "English", key: "en-US" }
];
</script>

<template>
  <header class="app-header">
    <div class="app-header-row">
      <n-button v-if="isMobile && authed" quaternary circle size="small" @click="emit('menu')">
        <template #icon><n-icon :component="MenuOutline" /></template>
      </n-button>

      <img :src="claudeIcon" alt="Claude" class="brand-logo" />
      <strong style="font-size: 15px; letter-spacing: 0.3px;">ClaudeGate</strong>
      <!-- 版本徽标兼更新提示：有新版本时变成可点的暖色标签 -->
      <!-- 版本徽标与号池计数在手机上收起来：那一行放不下，会把退出按钮挤出屏幕 -->
      <n-tooltip v-if="version && !isMobile" placement="bottom">
        <template #trigger>
          <n-tag
            size="tiny"
            :bordered="false"
            :type="hasUpdate ? 'warning' : 'default'"
            class="mono"
            style="cursor: pointer"
            @click="openNotes"
          >
            v{{ version }}<template v-if="hasUpdate"> · {{ t("update.available") }}</template>
          </n-tag>
        </template>
        <span v-if="hasUpdate">{{ t("update.tipNew", { v: updateInfo?.latest ?? "" }) }}</span>
        <span v-else-if="updateInfo?.latest">{{ t("update.tipOkClick") }}</span>
        <span v-else-if="updateInfo?.error">{{ updateInfo.error }}</span>
        <span v-else>{{ t("update.tipOk") }}</span>
      </n-tooltip>

      <div style="flex: 1" />

      <n-tooltip v-if="authed && pool && !isMobile" placement="bottom">
        <template #trigger>
          <n-tag size="small" :bordered="false" :type="pool.active > 0 ? 'success' : 'error'">
            {{ pool.active }} / {{ pool.total }}
          </n-tag>
        </template>
        {{ t("nav.pool") }}
      </n-tooltip>

      <n-tooltip v-if="!isMobile" placement="bottom">
        <template #trigger>
          <span class="net-indicator" :class="{ 'is-active': active }">
            <n-spin v-if="active" :size="12" />
            <span v-else class="net-dot" />
            <span class="net-text">{{ active ? pending : "" }}</span>
          </span>
        </template>
        {{ active ? label : t("nav.idle") }}
      </n-tooltip>

      <n-tooltip placement="bottom">
        <template #trigger>
          <n-button size="tiny" quaternary circle @click="startTour">?</n-button>
        </template>
        {{ t("tour.replay") }}
      </n-tooltip>

      <n-tooltip placement="bottom">
        <template #trigger>
          <n-dropdown trigger="click" :options="langOptions" @select="(k: string) => setLocale(k as LocaleCode)">
            <n-button size="tiny" quaternary>{{ locale === "zh-CN" ? "中文" : "EN" }}</n-button>
          </n-dropdown>
        </template>
        {{ t("nav.language") }}
      </n-tooltip>

      <n-button v-if="authed" size="tiny" quaternary @click="emit('logout')">
        {{ isMobile ? t("nav.logoutShort") : t("nav.logout") }}
      </n-button>
    </div>

    <div v-if="!isMobile && authed" class="app-header-nav">
      <n-menu
        mode="horizontal"
        :value="current"
        :options="menuOptions"
        :responsive="false"
        @update:value="(k: string) => emit('go', k)"
      />
    </div>
  </header>

  <UpdateNotesModal ref="notesModal" :version="version" />
</template>
