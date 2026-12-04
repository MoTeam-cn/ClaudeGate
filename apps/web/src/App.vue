<script setup lang="ts">
import { computed, h } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useI18n } from "vue-i18n";
import {
  NConfigProvider, NMessageProvider, NDialogProvider, NNotificationProvider,
  NLayout, NLayoutSider, NLayoutHeader, NLayoutContent, NMenu, NButton, NText,
  NDropdown, darkTheme
} from "naive-ui";
import type { MenuOption } from "naive-ui";

import { NAV } from "./navigation";
import { LOCALES, useAppLocale } from "./i18n";
import type { LocaleCode } from "./i18n";
import { clearToken } from "./api/client";

const route = useRoute();
const router = useRouter();
const { t } = useI18n();
const { locale, naive, naiveDate, setLocale } = useAppLocale();

/* 菜单与路由同源 —— 都从 NAV 派生 */
const menu = computed<MenuOption[]>(() =>
  NAV.map((n) => ({ label: t("nav." + n.name), key: n.name }))
);

const isPublic = computed<boolean>(() => route.meta.public === true);
const active = computed<string>(() => String(route.name ?? "overview"));

const localeOptions = LOCALES.map((l) => ({ label: l.label, key: l.code }));

function go(key: string): void {
  void router.push({ name: key });
}

function logout(): void {
  clearToken();
  void router.replace({ name: "login" });
}
</script>

<template>
  <n-config-provider :theme="darkTheme" :locale="naive" :date-locale="naiveDate">
    <n-message-provider>
      <n-dialog-provider>
        <n-notification-provider>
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
        </n-notification-provider>
      </n-dialog-provider>
    </n-message-provider>
  </n-config-provider>
</template>
