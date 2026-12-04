<script setup lang="ts">
import { computed } from "vue";
import { NButton, NDropdown, NIcon, NMenu, NSpin, NTag, NTooltip } from "naive-ui";
import { MenuOutline } from "@vicons/ionicons5";

import claudeIcon from "../../assets/claude.svg";
import { NAV } from "../../navigation";
import { useNetActivity } from "../../composables/useNetActivity";
import { useAppLocale } from "../../i18n";
import type { LocaleCode } from "../../i18n";

/**
 * 顶栏。结构与 codex-gateway 的 AppHeader 一致：
 * 一行「品牌 + 全局状态 + 语言/退出」，一行横排导航，整体 sticky。
 */
defineProps<{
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
const { t, locale, setLocale } = useAppLocale();

const menuOptions = computed(() => NAV.map((n) => ({ label: t("nav." + n.name), key: n.name })));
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
      <n-tag v-if="version" size="tiny" :bordered="false" class="mono" style="opacity: 0.6;">v{{ version }}</n-tag>

      <div style="flex: 1" />

      <n-tooltip v-if="authed && pool" placement="bottom">
        <template #trigger>
          <n-tag size="small" :bordered="false" :type="pool.active > 0 ? 'success' : 'error'">
            {{ pool.active }} / {{ pool.total }}
          </n-tag>
        </template>
        {{ t("nav.pool") }}
      </n-tooltip>

      <n-tooltip placement="bottom">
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
