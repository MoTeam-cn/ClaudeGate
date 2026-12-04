<script setup lang="ts">
import { computed } from "vue";
import { useRoute, useRouter } from "vue-router";
import {
  NConfigProvider, NMessageProvider, NDialogProvider, NNotificationProvider,
  NLayout, NLayoutSider, NLayoutHeader, NLayoutContent, NMenu, NButton, NText,
  darkTheme, zhCN, dateZhCN
} from "naive-ui";
import type { MenuOption } from "naive-ui";

const route = useRoute();
const router = useRouter();

const menu: MenuOption[] = [
  { label: "概览", key: "overview" },
  { label: "号池", key: "accounts" },
  { label: "API Key", key: "keys" },
  { label: "请求日志", key: "reqlogs" },
  { label: "运行日志", key: "rtlogs" },
  { label: "设置", key: "settings" }
];

const isPublic = computed<boolean>(() => route.meta.public === true);
const active = computed<string>(() => String(route.name ?? "overview"));

function go(key: string): void {
  void router.push({ name: key });
}

function logout(): void {
  localStorage.removeItem("cg_admin");
  location.hash = "#/login";
  location.reload();
}
</script>

<template>
  <n-config-provider :theme="darkTheme" :locale="zhCN" :date-locale="dateZhCN">
    <n-message-provider>
      <n-dialog-provider>
        <n-notification-provider>
          <!-- 登录页不套外壳 -->
          <router-view v-if="isPublic" />

          <n-layout v-else class="cg-layout" has-sider>
            <n-layout-sider bordered :width="196" collapse-mode="width" :collapsed-width="0" show-trigger>
              <div class="cg-brand">
                <span>ClaudeGate</span>
                <span class="cg-brand__sub">号池网关</span>
              </div>
              <n-menu :value="active" :options="menu" @update:value="go" />
            </n-layout-sider>
            <n-layout>
              <n-layout-header bordered style="padding: 10px 20px; display: flex; align-items: center; gap: 12px;">
                <n-text depth="3" style="font-size: 12px;">Fastify · 指纹守卫 · 号池调度</n-text>
                <div style="flex: 1" />
                <n-button size="small" quaternary @click="logout">退出</n-button>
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
