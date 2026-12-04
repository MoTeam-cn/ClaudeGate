<script setup lang="ts">
import { computed } from "vue";
import { NButton, NDropdown, NMenu, NSpin, NTag, NTooltip } from "naive-ui";

import logoUrl from "../../assets/logo.svg";
import { useNetActivity } from "../../composables/useNetActivity";
import { useAppLocale } from "../../i18n";
import type { LocaleCode } from "../../i18n";

/**
 * 顶栏：sticky 置顶 + 横排导航（窄屏收进抽屉）。
 * 右侧是全局加载状态、语言切换、退出。
 */
const props = defineProps<{
  version: string;
  authed: boolean;
  isMobile: boolean;
  current: string;
  currentLabel: string;
  menuOptions: Array<{ key: string; label: string }>;
}>();

const emit = defineEmits<{
  (e: "go", key: string): void;
  (e: "open-drawer"): void;
  (e: "logout"): void;
}>();

const { pending, active, label } = useNetActivity();
const { t, locale, setLocale } = useAppLocale();

const langOptions = computed(() => [
  { label: "中文", key: "zh-CN" },
  { label: "English", key: "en-US" }
]);
</script>

<template>
  <header class="app-header">
    <div class="app-header-row">
      <n-button v-if="isMobile && authed" quaternary circle size="small" @click="emit('open-drawer')">
        <template #icon><span style="font-size: 15px">☰</span></template>
      </n-button>

      <!-- 走打包器而不是 public/：面板可能挂在任意前缀下，需要产物里是相对 URL -->
      <img :src="logoUrl" alt="ClaudeGate" class="brand-logo" />
      <strong style="font-size: 15px; letter-spacing: 0.3px">ClaudeGate</strong>
      <n-tag v-if="version" size="tiny" :bordered="false" class="mono" style="opacity: 0.75">{{ version }}</n-tag>
      <n-tag v-if="isMobile && authed" size="small" type="info" :bordered="false">{{ currentLabel }}</n-tag>

      <div style="flex: 1" />

      <!-- 右上角全局加载状态：只在真有请求在飞时转，悬停看是哪个 -->
      <n-tooltip placement="bottom">
        <template #trigger>
          <span class="net-indicator" :class="{ 'is-active': active }">
            <n-spin v-if="active" :size="12" />
            <span v-else class="net-dot" />
            <span class="net-text">{{ active ? pending : "" }}</span>
          </span>
        </template>
        {{ label }}
      </n-tooltip>

      <n-tooltip placement="bottom">
        <template #trigger>
          <n-dropdown trigger="click" :options="langOptions" @select="(k: string) => setLocale(k as LocaleCode)">
            <n-button size="tiny" quaternary>{{ locale === "zh-CN" ? "中文" : "EN" }}</n-button>
          </n-dropdown>
        </template>
        {{ t("nav.language") }}
      </n-tooltip>

      <n-button v-if="authed" size="tiny" quaternary @click="emit('logout')">{{ t("nav.logout") }}</n-button>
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
</template>
