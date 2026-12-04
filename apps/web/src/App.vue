<script setup lang="ts">
import { computed } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useI18n } from "vue-i18n";
import {
  NConfigProvider, NMessageProvider, NDialogProvider, NNotificationProvider, NLoadingBarProvider,
  NLayout, NLayoutSider, NLayoutHeader, NLayoutContent, NMenu, NButton, NText,
  NDropdown, darkTheme
} from "naive-ui";
import type { MenuOption } from "naive-ui";

import TopProgress from "./components/TopProgress.vue";
import RequestIndicator from "./components/RequestIndicator.vue";
import { NAV } from "./navigation";
import { LOCALES, useAppLocale } from "./i18n";
import type { LocaleCode } from "./i18n";
import { logout as apiLogout } from "./api/session";

const route = useRoute();
const router = useRouter();
const { t } = useI18n();
const { locale, naive, naiveDate, setLocale } = useAppLocale();

/* 菜单与路由同源 —— 都从 NAV 派生 */
const menu = computed<MenuOption[]>(() => NAV.map((n) => ({ label: t("nav." + n.name), key: n.name })));

const isPublic = computed<boolean>(() => route.meta.public === true);
const active = computed<string>(() => String(route.name ?? "overview"));
const localeOptions = LOCALES.map((l) => ({ label: l.label, key: l.code }));

function go(key: string): void {
  void router.push({ name: key });
}

async function logout(): Promise<void> {
  await apiLogout();
  void router.replace({ name: "login" });
}
</script>

<template>
  <n-config-provider :theme="darkTheme" :locale="naive" :date-locale="naiveDate">
    <n-message-provider>
      <n-dialog-provider>
        <n-notification-provider>
          <n-loading-bar-provider>
            <!-- 顶部加载进度条：路由切换与在途请求共用这一条 -->
            <top-progress />

            <!-- 登录页不套外壳 -->
            <router-view v-if="isPublic" />

            <n-layout v-else class="cg-layout" has-sider>
              <n-layout-sider bordered :width="196" collapse-mode="width" :collapsed-width="0" show-trigger>
                <div class="cg-brand">
                  <span>{{ t('app.name') }}</span>
                </div>
                <n-menu :value="active" :options="menu" @update:value="go" />
              </n-layout-sider>

              <n-layout>
                <n-layout-header bordered class="cg-header">
                  <n-text depth="3" style="font-size: 12px;">{{ t('app.tagline') }}</n-text>
                  <div style="flex: 1" />
                  <!-- 右上角 loading 图标：有请求在飞就转，悬停看是哪个请求 -->
                  <request-indicator />
                  <n-dropdown
                    trigger="click"
                    :options="localeOptions"
                    :value="locale"
                    @select="(k: LocaleCode) => setLocale(k)"
                  >
                    <n-button size="small" quaternary>{{ t('app.language') }}</n-button>
                  </n-dropdown>
                  <n-button size="small" quaternary @click="logout">{{ t('app.logout') }}</n-button>
                </n-layout-header>

                <n-layout-content class="cg-content">
                  <router-view />
                </n-layout-content>
              </n-layout>
            </n-layout>
          </n-loading-bar-provider>
        </n-notification-provider>
      </n-dialog-provider>
    </n-message-provider>
  </n-config-provider>
</template>
