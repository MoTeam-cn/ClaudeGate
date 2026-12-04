<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import {
  NConfigProvider, NDialogProvider, NDrawer, NDrawerContent, NLayout, NLayoutContent,
  NLayoutHeader, NLayoutSider, NMessageProvider, NNotificationProvider,
  darkTheme, dateEnUS, dateZhCN, enUS, zhCN
} from "naive-ui";

import AppSider from "./components/layout/AppSider.vue";
import AppTopbar from "./components/layout/AppTopbar.vue";
import ProgressTop from "./components/layout/ProgressTop.vue";
import UiBridge from "./components/UiBridge.vue";
import { GROUPS, NAV } from "./navigation";
import { authed, backendVersion, logout as apiLogout, markUnauthenticated } from "./api/session";
import { useOverview } from "./composables/useOverview";
import { useIsMobile } from "./composables/useMedia";
import { useAppLocale } from "./i18n";
import { setUnauthorizedHandler } from "./api/client";
import { toast } from "./ui";

/**
 * 外壳。
 *
 * n-layout 的三段式：sider 固定、header 吸顶、内容自然滚动。
 * 侧栏状态记在 localStorage —— 大屏上折叠一次，之后每次进来都还是折叠的。
 */
const route = useRoute();
const router = useRouter();
const { t, naive, naiveDate } = useAppLocale();
const isMobile = useIsMobile();
const { data: overview, refresh: refreshOverview, reset: resetOverview } = useOverview();

const COLLAPSE_KEY = "cg_sider_collapsed";
const collapsed = ref(localStorage.getItem(COLLAPSE_KEY) === "1");
const drawerOpen = ref(false);

function setCollapsed(v: boolean): void {
  collapsed.value = v;
  localStorage.setItem(COLLAPSE_KEY, v ? "1" : "0");
}

const isLogin = computed(() => route.name === "login");

const currentItem = computed(() => NAV.find((n) => n.name === String(route.name)) ?? null);
const pageLabel = computed(() => (currentItem.value ? t("nav." + currentItem.value.name) : ""));
const groupLabel = computed(() => (currentItem.value ? t(currentItem.value.group) : ""));

const pool = computed(() => overview.value?.pool ?? null);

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

/* 401 统一送回登录页（client.ts 只负责通知） */
setUnauthorizedHandler(() => {
  markUnauthenticated();
  if (route.name !== "login") {
    resetOverview();
    void router.replace({ name: "login", query: { next: route.fullPath } });
  }
});

/* 登录后拉一次号池数字给侧栏用；切回概览时顺手刷新 */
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
  Layout: { color: "#0b0d11", siderColor: "#0e1116", headerColor: "#0e1116" },
  Card: { borderColor: "#232833", paddingSmall: "12px 14px" },
  Menu: { itemHeight: "34px" },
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

          <!-- 登录页是独立的一屏，不要外壳 -->
          <router-view v-if="isLogin" />

          <n-layout v-else has-sider style="min-height: 100vh;">
            <n-layout-sider
              v-if="!isMobile"
              bordered
              collapse-mode="width"
              :width="228"
              :collapsed-width="64"
              :collapsed="collapsed"
              :native-scrollbar="false"
              show-trigger="bar"
              content-style="height: 100vh;"
              style="position: sticky; top: 0; height: 100vh;"
              @update:collapsed="setCollapsed"
              @collapse="setCollapsed(true)"
              @expand="setCollapsed(false)"
            >
              <app-sider
                :collapsed="collapsed"
                :current="String(route.name ?? '')"
                :version="backendVersion"
                :pool="pool"
                @go="go"
              />
            </n-layout-sider>

            <n-layout style="min-width: 0;">
              <n-layout-header
                bordered
                style="position: sticky; top: 0; z-index: 15; backdrop-filter: blur(8px);"
              >
                <app-topbar
                  :authed="authed"
                  :is-mobile="isMobile"
                  :current="String(route.name ?? '')"
                  :group-label="groupLabel"
                  :page-label="pageLabel"
                  @menu="drawerOpen = true"
                  @logout="logout"
                />
              </n-layout-header>

              <n-layout-content content-style="padding: 18px 20px;">
                <router-view v-slot="{ Component }">
                  <transition name="fade" mode="out-in" appear>
                    <component :is="Component" :key="String(route.name ?? '')" />
                  </transition>
                </router-view>
              </n-layout-content>
            </n-layout>
          </n-layout>

          <!-- 窄屏：同一份菜单塞进抽屉 -->
          <n-drawer v-model:show="drawerOpen" :width="232" placement="left">
            <n-drawer-content :native-scrollbar="false" body-content-style="padding: 0;">
              <app-sider
                :collapsed="false"
                :current="String(route.name ?? '')"
                :version="backendVersion"
                :pool="pool"
                @go="go"
              />
            </n-drawer-content>
          </n-drawer>
        </n-notification-provider>
      </n-dialog-provider>
    </n-message-provider>
  </n-config-provider>
</template>
