<script setup lang="ts">
import { computed } from "vue";
import { NButton, NDropdown, NIcon, NMenu, NSpin, NTag, NTooltip } from "naive-ui";
import { LanguageOutline, LogOutOutline, MenuOutline } from "@vicons/ionicons5";

/* 官方 Claude 图形（来自 simple-icons 的品牌矢量），不是自己画的 */
import claudeIcon from "../../assets/claude.svg";
import { NAV } from "../../navigation";
import { useNetActivity } from "../../composables/useNetActivity";
import { useAppLocale } from "../../i18n";
import type { LocaleCode } from "../../i18n";

/**
 * 顶栏：一行品牌与全局状态，一行横排导航，整体 sticky 吸顶。
 *
 * 横排而不是侧栏：数据表页最怕两侧同时被挤，侧栏一上来就吃掉 220px；
 * 顶栏把宽度完整留给内容。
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
      <strong class="brand-name">ClaudeGate</strong>
      <n-tag v-if="version" size="tiny" :bordered="false" class="mono" style="opacity: 0.7;">v{{ version }}</n-tag>

      <div class="spacer" />

      <!-- 号池可用数：最常问的问题就是「还有号能跑吗」 -->
      <n-tooltip v-if="authed && pool">
        <template #trigger>
          <n-tag size="small" :bordered="false" :type="pool.active > 0 ? 'success' : 'error'">
            {{ pool.active }} / {{ pool.total }}
          </n-tag>
        </template>
        {{ t("nav.pool") }}
      </n-tooltip>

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

      <n-dropdown trigger="click" :options="langOptions" @select="(k: string) => setLocale(k as LocaleCode)">
        <n-button size="tiny" quaternary>
          <template #icon><n-icon :component="LanguageOutline" /></template>
          {{ locale === "zh-CN" ? "中" : "EN" }}
        </n-button>
      </n-dropdown>

      <n-button v-if="authed" size="tiny" quaternary @click="emit('logout')">
        <template #icon><n-icon :component="LogOutOutline" /></template>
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
</template>
