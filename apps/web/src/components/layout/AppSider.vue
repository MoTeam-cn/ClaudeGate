<script setup lang="ts">
import { computed } from "vue";
import { NMenu, NTag, NScrollbar } from "naive-ui";
import type { MenuOption } from "naive-ui";

import logoUrl from "../../assets/logo.svg";
import { GROUPS, NAV } from "../../navigation";
import { useAppLocale } from "../../i18n";
import { renderIcon } from "./renderIcon";

/**
 * 侧栏。
 *
 * 用 n-menu 的**分组**能力把 7 个页面分成「监控 / 配置 / 系统」三段 ——
 * 之前是把 7 项平铺，眼睛每次都要从头扫一遍。分组之后找东西是「先定位区、再看项」。
 *
 * 折叠态只留图标（64px），靠 n-layout-sider 自带的 trigger 切换，状态记在 localStorage。
 */
defineProps<{
  collapsed: boolean;
  current: string;
  /** 网关版本号，显示在品牌名下面 */
  version: string;
  /** 号池可用数 / 总数，显示在页脚 */
  pool?: { active: number; total: number } | null;
}>();

const emit = defineEmits<{ (e: "go", key: string): void }>();

const { t } = useAppLocale();

const menuOptions = computed<MenuOption[]>(() =>
  GROUPS.map((g) => ({
    type: "group" as const,
    label: t(g),
    key: g,
    children: NAV.filter((n) => n.group === g).map((n) => ({
      label: t("nav." + n.name),
      key: n.name,
      icon: renderIcon(n.icon as never)
    }))
  }))
);
</script>

<template>
  <div class="sider-inner">
    <div class="sider-brand">
      <img :src="logoUrl" alt="ClaudeGate" class="sider-logo" />
      <div v-if="!collapsed" class="sider-brand-text">
        <div class="sider-name">ClaudeGate</div>
        <div class="faint mono" style="font-size: 10.5px;">v{{ version || "—" }}</div>
      </div>
    </div>

    <n-scrollbar style="flex: 1 1 auto;">
      <n-menu
        :value="current"
        :options="menuOptions"
        :collapsed="collapsed"
        :collapsed-width="64"
        :collapsed-icon-size="19"
        :indent="18"
        @update:value="(k: string) => emit('go', k)"
      />
    </n-scrollbar>

    <div v-if="!collapsed" class="sider-foot">
      <div v-if="pool" class="sider-pool">
        <span class="faint">{{ t("nav.pool") }}</span>
        <n-tag size="tiny" :bordered="false" :type="pool.active > 0 ? 'success' : 'error'">
          {{ pool.active }} / {{ pool.total }}
        </n-tag>
      </div>
      <div class="faint" style="font-size: 11px;">Fastify · 指纹守卫</div>
    </div>
  </div>
</template>

<style scoped>
.sider-inner {
  display: flex;
  flex-direction: column;
  height: 100%;
  overflow: hidden;
}

.sider-brand {
  display: flex;
  align-items: center;
  gap: 10px;
  height: 56px;
  padding: 0 16px;
  flex: 0 0 auto;
  border-bottom: 1px solid var(--cg-line-soft);
}
.sider-logo {
  width: 24px;
  height: 24px;
  flex: 0 0 auto;
}
.sider-brand-text {
  min-width: 0;
}
.sider-name {
  font-size: 14.5px;
  font-weight: 600;
  letter-spacing: 0.3px;
  line-height: 1.2;
}

.sider-foot {
  flex: 0 0 auto;
  padding: 10px 16px 14px;
  border-top: 1px solid var(--cg-line-soft);
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.sider-pool {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11.5px;
}
</style>
