<script setup lang="ts">
import { computed } from "vue";
import { NButton, NDropdown, NIcon, NSpin, NTag, NTooltip } from "naive-ui";
import { LanguageOutline, LogOutOutline, MenuOutline } from "@vicons/ionicons5";

import { useNetActivity } from "../../composables/useNetActivity";
import { useAppLocale } from "../../i18n";
import type { LocaleCode } from "../../i18n";

/**
 * 顶栏。
 *
 * 左边是「当前在哪」：分组名 + 页面名（当面包屑用，不做成大标题 —— 页面里还有自己的工具栏）。
 * 右边是全局状态：在途请求、语言、退出。
 */
defineProps<{
  authed: boolean;
  isMobile: boolean;
  current: string;
  groupLabel: string;
  pageLabel: string;
}>();

const emit = defineEmits<{
  (e: "menu"): void;
  (e: "logout"): void;
}>();

const { pending, active, label } = useNetActivity();
const { t, locale, setLocale } = useAppLocale();

const langOptions = computed(() => [
  { label: "简体中文", key: "zh-CN" },
  { label: "English", key: "en-US" }
]);

const userOptions = computed(() => [{ label: t("nav.logout"), key: "logout", icon: () => null }]);
</script>

<template>
  <div class="topbar">
    <n-button v-if="isMobile && authed" quaternary circle size="small" @click="emit('menu')">
      <template #icon><n-icon :component="MenuOutline" /></template>
    </n-button>

    <div class="topbar-title">
      <span v-if="groupLabel" class="faint">{{ groupLabel }}</span>
      <span v-if="groupLabel" class="faint">/</span>
      <strong>{{ pageLabel }}</strong>
    </div>

    <div class="spacer" />

    <n-tooltip placement="bottom-end">
      <template #trigger>
        <span class="net" :class="{ 'is-active': active }">
          <n-spin v-if="active" :size="12" />
          <span v-else class="net-dot" />
          <span v-if="active" class="num">{{ pending }}</span>
        </span>
      </template>
      {{ active ? label : t("nav.idle") }}
    </n-tooltip>

    <n-dropdown
      trigger="click"
      :options="langOptions"
      @select="(k: string) => setLocale(k as LocaleCode)"
    >
      <n-button size="tiny" quaternary>
        <template #icon><n-icon :component="LanguageOutline" /></template>
        {{ locale === "zh-CN" ? "中" : "EN" }}
      </n-button>
    </n-dropdown>

    <n-dropdown v-if="authed" trigger="click" :options="userOptions" @select="emit('logout')">
      <n-button size="tiny" quaternary>
        <template #icon><n-icon :component="LogOutOutline" /></template>
      </n-button>
    </n-dropdown>
  </div>
</template>

<style scoped>
.topbar {
  display: flex;
  align-items: center;
  gap: 10px;
  height: 52px;
  padding: 0 16px;
}
.topbar-title {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 14px;
  min-width: 0;
}
.topbar-title strong {
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.net {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 20px;
  height: 24px;
  padding: 0 6px;
  border-radius: 6px;
  color: var(--cg-dim);
  font-size: 11px;
  transition: color 0.2s;
}
.net.is-active {
  color: var(--cg-accent);
}
.net-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--cg-ok);
}
</style>
