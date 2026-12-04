<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import {
  NConfigProvider, NDialogProvider, NDrawer, NDrawerContent, NMenu, NMessageProvider,
  NNotificationProvider, darkTheme, dateEnUS, dateZhCN, enUS, zhCN
} from "naive-ui";

import TopBar from "./components/layout/TopBar.vue";
import ProgressTop from "./components/layout/ProgressTop.vue";
import UiBridge from "./components/UiBridge.vue";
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
    primaryColor: "#5b8cff",
    primaryColorHover: "#7aa2ff",
    primaryColorPressed: "#4b7ae6",
    primaryColorSuppl: "#5b8cff",
    borderRadius: "10px",
    fontFamily: "var(--font-sans)",
    fontFamilyMono: "var(--font-mono)",
    bodyColor: "#0b0d11",
    cardColor: "#12151b",
    modalColor: "#181c24",
    popoverColor: "#181c24",
    tableColor: "#12151b",
    borderColor: "#232833",
    dividerColor: "#1b202a",
    textColorBase: "#e9edf5"
  },
  Card: { borderColor: "#232833", paddingSmall: "14px 16px" },
  DataTable: { thColor: "#12151b", tdColor: "#0f1218", borderColor: "#1b202a" }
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

          <template v-else>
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

            <main class="app-main">
              <div class="page">
                <router-view v-slot="{ Component }">
                  <transition name="fade" mode="out-in" appear>
                    <component :is="Component" :key="String(route.name ?? '')" />
                  </transition>
                </router-view>
              </div>
            </main>
          </template>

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
