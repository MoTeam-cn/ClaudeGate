<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { NButton, NDropdown, NEmpty, NIcon, NMenu, NModal, NSpace, NSpin, NTag, NTooltip } from "naive-ui";
import { MenuOutline } from "@vicons/ionicons5";

import claudeIcon from "../../assets/claude.svg";
import { NAV } from "../../navigation";
import { useNetActivity } from "../../composables/useNetActivity";
import { useUpdateCheck } from "../../composables/useUpdateCheck";
import { useAppLocale } from "../../i18n";
import type { LocaleCode } from "../../i18n";

/**
 * 顶栏。结构与 codex-gateway 的 AppHeader 一致：
 * 一行「品牌 + 全局状态 + 语言/退出」，一行横排导航，整体 sticky。
 */
const props = defineProps<{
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
const { info: updateInfo, hasUpdate, checkForUpdate } = useUpdateCheck();
const { t, locale, setLocale } = useAppLocale();

const menuOptions = computed(() => NAV.map((n) => ({ label: t("nav." + n.name), key: n.name })));
/* 顶栏挂一次检查即可：命中 6 小时缓存时不会发请求 */
onMounted(() => {
  if (props.version) void checkForUpdate(props.version);
});

/**
 * 版本徽标点击 → 面板内弹窗看更新说明（照 codex 的做法）。
 *
 * 不再 window.open 跳到发布页：跳到 GitHub 在国内经常打不开，
 * 而且发布说明本来就已经随 /api/update 一起取回来了。
 * markdown 用动态 import 引，不把 marked / dompurify 塞进首屏包。
 */
const showNotes = ref(false);
const notesHtml = ref("");
const rendering = ref(false);

async function openNotes(): Promise<void> {
  showNotes.value = true;
  /* 点开就是「我想看这版改了什么」，所以强制重查一次 ——
     否则会读到 localStorage 里那份最多 6 小时前的缓存，明明已经发新版还显示旧的说明 */
  await checkForUpdate(props.version, true);
  const md = updateInfo.value?.notes ?? "";
  if (!md) {
    notesHtml.value = "";
    return;
  }
  rendering.value = true;
  try {
    const [markedMod, purifyMod] = await Promise.all([import("marked"), import("dompurify")]);
    notesHtml.value = purifyMod.default.sanitize(markedMod.marked.parse(md) as string);
  } catch {
    notesHtml.value = "";
  } finally {
    rendering.value = false;
  }
}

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
      <!-- 版本徽标兼更新提示：有新版本时变成可点的暖色标签 -->
      <n-tooltip v-if="version" placement="bottom">
        <template #trigger>
          <n-tag
            size="tiny"
            :bordered="false"
            :type="hasUpdate ? 'warning' : 'default'"
            class="mono"
            style="cursor: pointer"
            @click="openNotes"
          >
            v{{ version }}<template v-if="hasUpdate"> · {{ t("update.available") }}</template>
          </n-tag>
        </template>
        <span v-if="hasUpdate">{{ t("update.tipNew", { v: updateInfo?.latest ?? "" }) }}</span>
        <span v-else-if="updateInfo?.latest">{{ t("update.tipOkClick") }}</span>
        <span v-else-if="updateInfo?.error">{{ updateInfo.error }}</span>
        <span v-else>{{ t("update.tipOk") }}</span>
      </n-tooltip>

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

  <!-- 版本说明弹窗：点顶栏版本徽标打开，内容就是发布说明本身 -->
  <n-modal v-model:show="showNotes" preset="card" :title="t('update.modalTitle')" style="max-width: 680px">
    <div class="update-head">
      <n-tag size="small" :bordered="false">{{ t("update.currentVersion", { v: version }) }}</n-tag>
      <n-tag size="small" :bordered="false" :type="hasUpdate ? 'warning' : 'success'">
        {{ t("update.latestVersion", { v: updateInfo?.latest ?? "—" }) }}
      </n-tag>
    </div>

    <n-spin v-if="rendering" size="small" />
    <div v-else-if="notesHtml" class="update-notes" v-html="notesHtml"></div>
    <n-empty v-else :description="updateInfo?.error || t('update.noNotes')" />

    <template #footer>
      <n-space justify="end">
        <n-button size="small" @click="showNotes = false">{{ t("common.close") }}</n-button>
        <n-button
          v-if="updateInfo?.url"
          size="small"
          type="primary"
          tag="a"
          :href="updateInfo.url"
          target="_blank"
          rel="noreferrer"
        >
          {{ t("update.openGithub") }}
        </n-button>
      </n-space>
    </template>
  </n-modal>
</template>

<style scoped>
.update-head {
  display: flex;
  gap: 8px;
  margin-bottom: 10px;
}
.update-notes {
  max-height: 52vh;
  overflow: auto;
  font-size: 13px;
  line-height: 1.65;
}
.update-notes :deep(h2) {
  font-size: 15px;
  margin: 14px 0 6px;
}
.update-notes :deep(h3) {
  font-size: 13.5px;
  margin: 12px 0 4px;
}
.update-notes :deep(ul) {
  padding-left: 18px;
  margin: 4px 0;
}
.update-notes :deep(code) {
  padding: 1px 4px;
  border-radius: 4px;
  background: rgba(127, 127, 127, 0.16);
  font-size: 12px;
}
.update-notes :deep(pre) {
  background: rgba(127, 127, 127, 0.12);
  padding: 10px;
  border-radius: 8px;
  overflow: auto;
}
/* 链接必须自己上色：marked 出来的 <a> 会吃浏览器默认蓝，在深色底上又脏又跳 */
.update-notes :deep(a) {
  color: #6ba1ff;
  text-decoration: none;
  word-break: break-all;
}
.update-notes :deep(a:hover) {
  color: #8cbaff;
  text-decoration: underline;
}
.update-notes :deep(strong) {
  color: inherit;
  font-weight: 600;
}
.update-notes :deep(blockquote) {
  margin: 8px 0;
  padding: 4px 10px;
  border-left: 3px solid rgba(127, 127, 127, 0.35);
  color: rgba(255, 255, 255, 0.72);
}
.update-notes :deep(hr) {
  border: none;
  border-top: 1px solid rgba(127, 127, 127, 0.24);
  margin: 12px 0;
}
</style>
