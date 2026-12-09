<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import {
  NBackTop, NConfigProvider, NDialogProvider, NDrawer, NDrawerContent, NMenu, NMessageProvider,
  NNotificationProvider, NTooltip, darkTheme, dateEnUS, dateZhCN, enUS, zhCN
} from "naive-ui";

import TopBar from "./components/layout/TopBar.vue";
import ProgressTop from "./components/layout/ProgressTop.vue";
import UiBridge from "./components/UiBridge.vue";
import AppTour from "./components/AppTour.vue";
import { NAV } from "./navigation";
import { authed, backendVersion, logout as apiLogout, markUnauthenticated } from "./api/session";
import { setUnauthorizedHandler } from "./api/client";
import { useOverview } from "./composables/useOverview";
import { useIsMobile } from "./composables/useMedia";
import { useAppLocale } from "./i18n";
import { toast } from "./ui";

/**
 * 外壳。
 *
 * 顶部两行（品牌/状态 + 横排导航）吸顶，内容区给满宽度、最大 1600 居中。
 * 只有登录页是独立整屏，不套外壳。
 */
const route = useRoute();
const router = useRouter();
const { t, naive, naiveDate } = useAppLocale();
const isMobile = useIsMobile();
const { data: overview, refresh: refreshOverview, reset: resetOverview } = useOverview();

const drawerOpen = ref(false);
const isLogin = computed(() => route.name === "login");
const pool = computed(() => overview.value?.pool ?? null);

const menuOptions = computed(() => NAV.map((n) => ({ label: t("nav." + n.name), key: n.name })));

function go(key: string): void {
  const hit = NAV.find((n) => n.name === key);
  if (!hit) return;
  drawerOpen.value = false;
  void router.push(hit.path);
}

async function logout(): Promise<void> {
  await apiLogout();
  resetOverview();
  toast.success(t("nav.loggedOut"));
  void router.replace({ name: "login" });
}

setUnauthorizedHandler(() => {
  markUnauthenticated();
  if (route.name !== "login") {
    resetOverview();
    void router.replace({ name: "login", query: { next: route.fullPath } });
  }
});

onMounted(() => {
  if (authed.value) void refreshOverview(true);
});
watch(
  () => route.name,
  (name) => {
    if (name === "login") return;
    if (authed.value) void refreshOverview(name === "overview");
  }
);
/* 切页回到顶部，否则从长日志页切到概览会停在半空 */
watch(() => route.fullPath, () => window.scrollTo({ top: 0 }));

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
</script>

<template>
  <n-config-provider :theme="darkTheme" :locale="naive" :date-locale="naiveDate" :theme-overrides="themeOverrides">
    <n-message-provider :max="3" placement="top">
      <n-dialog-provider>
        <n-notification-provider :max="4" placement="bottom-right">
          <ui-bridge />
          <progress-top />

          <router-view v-if="isLogin" />

          <div v-if="!isLogin" class="app-shell">
            <top-bar
              :authed="authed"
              :is-mobile="isMobile"
              :current="String(route.name ?? '')"
              :version="backendVersion"
              :pool="pool"
              @go="go"
              @menu="drawerOpen = true"
              @logout="logout"
            />

            <main class="app-main" :style="{ padding: isMobile ? '10px' : '16px 20px' }">
              <router-view v-slot="{ Component }">
                <transition name="fade" mode="out-in" appear>
                  <component :is="Component" :key="String(route.name ?? '')" />
                </transition>
              </router-view>
            </main>
          </div>

          <!-- 长页（日志 / 号池）滑到底后一键回顶 -->
          <n-back-top :right="18" :bottom="18" :visibility-height="220" />

          <app-tour v-if="authed && !isLogin" />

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
