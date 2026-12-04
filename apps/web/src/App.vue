<script setup lang="ts">
import { computed, defineAsyncComponent, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import {
  NConfigProvider, NDialogProvider, NDrawer, NDrawerContent, NMenu, NMessageProvider,
  NNotificationProvider, darkTheme, dateEnUS, dateZhCN, enUS, zhCN
} from "naive-ui";

import AppHeader from "./components/layout/AppHeader.vue";
import ProgressTop from "./components/layout/ProgressTop.vue";
import UiBridge from "./components/UiBridge.vue";
import { NAV } from "./navigation";
import { authed, backendVersion, logout as apiLogout } from "./api/session";
import { netPulse } from "./composables/useNetActivity";
import { useIsMobile } from "./composables/useMedia";
import { useAppLocale } from "./i18n";
import { toast } from "./ui";

/**
 * 外壳：sticky 顶栏 + 横排导航 + 内容区。
 *
 * 状态机交给路由守卫（见 router/index.ts）—— 这里只负责「画成什么样」，
 * 不再自己判断有没有登录，避免两处判断打架。
 */
const { t, naive, naiveDate } = useAppLocale();
const route = useRoute();
const router = useRouter();
const isMobile = useIsMobile();

const drawerOpen = ref(false);

const VIEWS = computed(() =>
  NAV.map((n) => ({ key: n.name, label: t("nav." + n.name), path: n.path }))
);
const menuOptions = computed(() => VIEWS.value.map((v) => ({ key: v.key, label: v.label })));
const currentLabel = computed(() => VIEWS.value.find((v) => v.key === String(route.name))?.label ?? "");

/** 登录页不显示顶栏与导航 */
const showChrome = computed(() => route.name !== "login");

const themeOverrides = {
  common: {
    primaryColor: "#4c8dff",
    primaryColorHover: "#6ba1ff",
    primaryColorPressed: "#3b78e0",
    borderRadius: "8px",
    fontFamily: "var(--font-sans)",
    fontFamilyMono: "var(--font-mono)"
  },
  Card: { paddingSmall: isMobile.value ? "10px 12px" : "16px 18px" }
};

function go(key: string): void {
  const hit = VIEWS.value.find((v) => v.key === key);
  if (!hit) return;
  if (key !== String(route.name)) netPulse();
  void router.push(hit.path);
  drawerOpen.value = false;
}

async function logout(): Promise<void> {
  await apiLogout();
  toast.success(t("nav.loggedOut"));
  void router.replace({ name: "login" });
}

/* 切页时把滚动条拉回顶部，否则从长日志页切到概览会停在半空 */
watch(() => route.fullPath, () => window.scrollTo({ top: 0 }));
</script>

<template>
  <n-config-provider :theme="darkTheme" :locale="naive" :date-locale="naiveDate" :theme-overrides="themeOverrides">
    <n-message-provider :max="3" placement="top">
      <n-dialog-provider>
        <n-notification-provider :max="4" placement="bottom-right">
          <!-- 必须在各 provider 之内：它把 message/dialog/notification 提到模块级，
               否则 App.vue 自己（provider 的宿主）调用 useMessage 会抛错 -->
          <ui-bridge />
          <progress-top />

          <div class="app-shell">
            <app-header
              v-if="showChrome"
              :version="backendVersion"
              :authed="authed"
              :is-mobile="isMobile"
              :current="String(route.name ?? '')"
              :current-label="currentLabel"
              :menu-options="menuOptions"
              @go="go"
              @open-drawer="drawerOpen = true"
              @logout="logout"
            />

            <main class="app-main" :style="{ padding: isMobile ? '10px' : '16px 20px' }">
              <div class="page">
                <router-view v-slot="{ Component }">
                  <transition name="fade" mode="out-in" appear>
                    <component :is="Component" :key="String(route.name ?? '')" />
                  </transition>
                </router-view>
              </div>
            </main>
          </div>

          <n-drawer v-model:show="drawerOpen" :width="220" placement="left">
            <n-drawer-content title="ClaudeGate" closable>
              <n-menu :value="String(route.name ?? '')" :options="menuOptions" @update:value="go" />
            </n-drawer-content>
          </n-drawer>
        </n-notification-provider>
      </n-dialog-provider>
    </n-message-provider>
  </n-config-provider>
</template>
