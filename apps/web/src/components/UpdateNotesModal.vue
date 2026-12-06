<script setup lang="ts">
/** tag 可能带 v/vv 前缀（历史缓存/GitHub 返回），统一剥干净再显示 */
function stripV(v: string | null | undefined): string {
  return (v ?? "").replace(/^v+/i, "");
}
import { ref } from "vue";
import { useI18n } from "vue-i18n";
import { NButton, NEmpty, NModal, NSkeleton, NSpace, NSpin, NTag } from "naive-ui";

import { useUpdateCheck } from "@/composables/useUpdateCheck";
import { fmtTime } from "@/utils/format";

/**
 * 「版本与更新说明」弹窗。
 *
 * 顶栏的版本徽标、设置页「关于」里的按钮都用它 —— 之前这段逻辑只在顶栏里，
 * 设置页只能看到一堆原始字段，两边体验不一致。
 *
 * 打开时强制重查一次：用户点它就是想看「这版改了什么」，
 * 不该读到最多 6 小时前的 localStorage 缓存。
 */
const props = defineProps<{ version: string }>();

const { t } = useI18n();
const { info, hasUpdate, checkForUpdate } = useUpdateCheck();

const show = ref(false);
const html = ref("");
const rendering = ref(false);
/*
 * fetching：请求后端/接口还没回来。
 *
 * 之前只有 rendering（渲染 markdown 那一下），网络这一段是空窗 ——
 * 弹窗先画出来，notes 还是空，于是先显示「没有更新内容」，数据到了才换成正文。
 * 用户看到的就是「先报错再纠正」。现在这一段也给他一个加载态。
 */
const fetching = ref(false);

function publishedText(): string {
  const iso = info.value?.publishedAt;
  if (!iso) return "—";
  const ts = Date.parse(iso);
  return Number.isFinite(ts) ? fmtTime(ts) : iso;
}

async function open(): Promise<void> {
  show.value = true;
  html.value = "";
  fetching.value = true;
  try {
    await checkForUpdate(props.version, true);
  } finally {
    fetching.value = false;
  }
  const md = info.value?.notes ?? "";
  if (!md) {
    html.value = "";
    return;
  }
  rendering.value = true;
  try {
    /* 动态 import：marked / dompurify 不进首屏包 */
    const [markedMod, purifyMod] = await Promise.all([import("marked"), import("dompurify")]);
    html.value = purifyMod.default.sanitize(markedMod.marked.parse(md) as string);
  } catch {
    html.value = "";
  } finally {
    rendering.value = false;
  }
}

defineExpose({ open });
</script>

<template>
  <n-modal v-model:show="show" preset="card" :title="t('update.modalTitle')" style="max-width: 680px">
    <div class="update-head">
      <n-tag size="small" :bordered="false">{{ t("update.currentVersion", { v: version || "—" }) }}</n-tag>
      <n-tag v-if="!fetching" size="small" :bordered="false" :type="hasUpdate ? 'warning' : 'success'">
        {{ t("update.latestVersion", { v: info?.latest ? stripV(info.latest) && "v" + stripV(info.latest) : "—" }) }}
      </n-tag>
      <n-tag v-else size="small" :bordered="false">{{ t("update.checking") }}</n-tag>
      <span class="cell-sub" style="font-size: 12px">{{ t("update.publishedAt") }}：{{ publishedText() }}</span>
    </div>

    <!-- 加载顺序：拉数据 → 渲染 markdown → 有内容 / 真没有 -->
    <n-skeleton v-if="fetching" text :repeat="6" />
    <n-spin v-else-if="rendering" size="small" />
    <div v-else-if="html" class="update-notes" v-html="html"></div>
    <n-empty v-else :description="info?.error || t('update.noNotes')" />

    <template #footer>
      <n-space justify="end">
        <n-button size="small" @click="show = false">{{ t("common.close") }}</n-button>
        <n-button
          v-if="info?.url"
          size="small"
          type="primary"
          tag="a"
          :href="info.url"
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
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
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
.update-notes :deep(a) {
  color: #6ba1ff;
  text-decoration: none;
  word-break: break-all;
}
.update-notes :deep(a:hover) {
  color: #8cbaff;
  text-decoration: underline;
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
