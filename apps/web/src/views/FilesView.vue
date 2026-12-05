<script setup lang="ts">
import { computed, h, onMounted, ref } from "vue";
import { useRoute } from "vue-router";
import { useI18n } from "vue-i18n";
import { NAlert, NButton, NCard, NDataTable, NEmpty, NSpin, NTag } from "naive-ui";
import { marked } from "marked";
import DOMPurify from "dompurify";
import VueJsonPretty from "vue-json-pretty";
import "vue-json-pretty/lib/styles.css";

import { ApiError, get } from "@/api/client";
import { useTableHeight } from "@/composables/useTableHeight";

interface RootInfo {
  id: string;
  label: string;
  available: boolean;
}
interface FileEntry {
  name: string;
  path: string;
  dir: boolean;
  size: number;
  mtime: number;
}
interface Listing {
  root: string;
  path: string;
  entries: FileEntry[];
}
interface Preview {
  root: string;
  path: string;
  name: string;
  size: number;
  mtime: number;
  kind: "text" | "image" | "binary";
  text?: string;
  dataUrl?: string;
  truncated?: boolean;
  note?: string;
}

const { t, locale } = useI18n();

const route = useRoute();
const roots = ref<RootInfo[]>([]);
const root = ref("data");
const listing = ref<Listing | null>(null);
const preview = ref<Preview | null>(null);
const errorText = ref("");
const loading = ref(false);

const tableMaxH = useTableHeight(430);

/* ---------- 格式化 ---------- */
function sizeText(n: number): string {
  if (n < 1024) return n + " B";
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
  return (n / 1024 / 1024).toFixed(2) + " MB";
}
function timeText(sec: number): string {
  return new Date(sec * 1000).toLocaleString(locale.value === "en-US" ? "en-US" : "zh-CN", { hour12: false });
}

/** 面包屑：把当前路径拆成可点的段 */
const crumbs = computed(() => {
  /* 根目录不放进面包屑 —— 上面已经有 root 的切换按钮了，
     重复一个同名的「data」会让人以为进到了子目录 */
  const parts = (listing.value?.path ?? "").split("/").filter(Boolean);
  const out: Array<{ label: string; path: string }> = [];
  let acc = "";
  for (const p of parts) {
    acc = acc ? acc + "/" + p : p;
    out.push({ label: p, path: acc });
  }
  return out;
});

const isMarkdown = computed(() => /\.(md|markdown)$/i.test(preview.value?.name ?? ""));

/** JSON 文件：解析成对象交给 vue-json-pretty 渲染（可折叠、带行号），
    解析失败就退回纯文本 —— 不能因为格式不对就什么都不给看 */
const jsonData = computed(() => {
  const p = preview.value;
  if (!p || p.kind !== "text" || !p.text) return null;
  if (!/\.json$/i.test(p.name)) return null;
  try {
    return JSON.parse(p.text) as unknown;
  } catch {
    return null;
  }
});

/** markdown 渲染结果：过 DOMPurify，别让文档里的 html 直接进 DOM */
const mdHtml = computed(() => {
  if (!preview.value || preview.value.kind !== "text" || !isMarkdown.value) return "";
  try {
    return DOMPurify.sanitize(marked.parse(preview.value.text ?? "") as string);
  } catch {
    return "";
  }
});

/* ---------- 数据 ---------- */
async function loadRoots(): Promise<void> {
  try {
    roots.value = await get<RootInfo[]>("/files/roots");
    const first = roots.value.find((r) => r.available);
    if (first) root.value = first.id;
  } catch (e) {
    errorText.value = e instanceof ApiError ? e.msg : String(e);
  }
}

async function loadList(path = ""): Promise<void> {
  loading.value = true;
  errorText.value = "";
  try {
    listing.value = await get<Listing>("/files?root=" + encodeURIComponent(root.value) + "&path=" + encodeURIComponent(path));
    preview.value = null;
  } catch (e) {
    errorText.value = e instanceof ApiError ? e.msg : String(e);
  } finally {
    loading.value = false;
  }
}

async function open(entry: FileEntry): Promise<void> {
  if (entry.dir) {
    await loadList(entry.path);
    return;
  }
  errorText.value = "";
  try {
    preview.value = await get<Preview>(
      "/files/read?root=" + encodeURIComponent(root.value) + "&path=" + encodeURIComponent(entry.path)
    );
  } catch (e) {
    errorText.value = e instanceof ApiError ? e.msg : String(e);
  }
}

function switchRoot(id: string): void {
  root.value = id;
  void loadList("");
}

/**
 * 深链：`#/files?root=docs&path=templates.md`
 *
 * 面板里别的页面要指一份文档过来（模板页就是），直接 push 这个地址即可。
 * 打开时把目录切到目标所在的那一级、并把文件读出来，省得人手点两层。
 */
async function applyDeepLink(): Promise<boolean> {
  const qRoot = String(route.query.root ?? "").trim();
  const qPath = String(route.query.path ?? "").trim();
  if (!qRoot) return false;
  if (!roots.value.some((r) => r.id === qRoot && r.available)) return false;

  root.value = qRoot;
  const dir = qPath.includes("/") ? qPath.slice(0, qPath.lastIndexOf("/")) : "";
  await loadList(dir);
  if (!qPath) return true;

  const name = qPath.slice(qPath.lastIndexOf("/") + 1);
  const hit = (listing.value?.entries ?? []).find((e) => !e.dir && e.name === name);
  if (hit) await open(hit);
  return true;
}

onMounted(async () => {
  await loadRoots();
  if (await applyDeepLink()) return;
  await loadList("");
});

/* ---------- 列表列 ---------- */
const columns = computed(() => [
  {
    title: t("files.colName"),
    key: "name",
    /* 固定居左：文件名是这张表的主键，滑到右边也要看得见 */
    width: 260,
    fixed: "left" as const,
    ellipsis: { tooltip: true },
    render: (e: FileEntry) =>
      h("span", { class: e.dir ? "mono" : "mono dim" }, (e.dir ? "▸ " : "") + e.name)
  },
  {
    title: t("files.colSize"),
    key: "size",
    width: 110,
    align: "right" as const,
    render: (e: FileEntry) => h("span", { class: "cell-sub" }, e.dir ? "—" : sizeText(e.size))
  },
  {
    title: t("files.colTime"),
    key: "mtime",
    width: 170,
    align: "right" as const,
    render: (e: FileEntry) => h("span", { class: "cell-sub" }, timeText(e.mtime))
  }
]);
</script>

<template>
  <div class="page">
    <div class="files-layout">
      <n-card size="small" :title="t('files.title')">
        <template #header-extra>
          <span class="cell-sub">{{ listing?.entries.length ?? 0 }}</span>
        </template>

        <div class="files-bar">
          <n-button
            v-for="r in roots"
            :key="r.id"
            size="tiny"
            :type="root === r.id ? 'primary' : 'default'"
            :quaternary="root !== r.id"
            :disabled="!r.available"
            @click="switchRoot(r.id)"
          >
            {{ r.label }}
          </n-button>
          <span v-if="crumbs.length" class="files-crumbs">
            <n-button text size="tiny" @click="loadList('')">/</n-button>
            <template v-for="(c, i) in crumbs" :key="c.path">
              <span v-if="i" class="cell-sub">/</span>
              <n-button text size="tiny" @click="loadList(c.path)">{{ c.label }}</n-button>
            </template>
          </span>
        </div>

        <n-alert v-if="errorText" type="error" :bordered="false" closable style="margin: 8px 0" @close="errorText = ''">
          {{ errorText }}
        </n-alert>

        <n-data-table
          :columns="columns"
          :data="listing?.entries ?? []"
          :row-key="(e: FileEntry) => e.path"
          :loading="loading"
          size="small"
          :bordered="false"
          :max-height="tableMaxH"
          :scroll-x="560"
          :row-props="(e: FileEntry) => ({ style: 'cursor: pointer', onClick: () => open(e) })"
        />
      </n-card>

      <n-card size="small" :title="preview?.name ?? t('files.preview')" class="files-preview">
        <template #header-extra>
          <span v-if="preview" class="cell-sub">
            {{ preview.kind }} · {{ sizeText(preview.size) }}
            <template v-if="preview.truncated"> · {{ t("files.truncated") }}</template>
          </span>
        </template>

        <n-empty v-if="!preview" :description="t('files.pick')" />

        <template v-else>
          <n-alert v-if="preview.note" type="info" :bordered="false" style="margin-bottom: 8px">
            {{ preview.note }}
          </n-alert>

          <img v-if="preview.kind === 'image'" :src="preview.dataUrl" class="files-img" :alt="preview.name" />

          <div v-else-if="preview.kind === 'text' && isMarkdown" class="files-md" v-html="mdHtml"></div>

          <div v-else-if="jsonData !== null" class="files-json">
            <vue-json-pretty
              :data="(jsonData as never)"
              :deep="3"
              :show-length="true"
              :show-line="true"
              theme="dark"
            />
          </div>

          <pre v-else-if="preview.kind === 'text'" class="mono files-text">{{ preview.text }}</pre>

          <n-empty v-else :description="t('files.binary')" />
        </template>
      </n-card>
    </div>
  </div>
</template>

<style scoped>
.files-layout {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 10px;
  align-items: start;
}
@media (max-width: 1100px) {
  .files-layout {
    /* 同上：minmax(0, 1fr) 才有资格被压窄 */
    grid-template-columns: minmax(0, 1fr);
  }
}
.files-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 8px;
}
.files-crumbs {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  font-size: 12px;
  flex-wrap: wrap;
}
.files-text {
  margin: 0;
  padding: 10px;
  border-radius: 8px;
  background: rgba(127, 127, 127, 0.1);
  max-height: 62vh;
  overflow: auto;
  font-size: 12px;
  white-space: pre-wrap;
  word-break: break-word;
}
.files-json {
  max-height: 62vh;
  overflow: auto;
  padding: 6px 8px;
  border-radius: 8px;
  background: rgba(127, 127, 127, 0.08);
  font-size: 12px;
}
.files-img {
  max-width: 100%;
  max-height: 62vh;
  border-radius: 8px;
}
.files-md {
  max-height: 62vh;
  overflow: auto;
  font-size: 13px;
  line-height: 1.65;
}
.files-md :deep(pre) {
  background: rgba(127, 127, 127, 0.12);
  padding: 10px;
  border-radius: 8px;
  overflow: auto;
}
.files-md :deep(a) {
  color: #6ba1ff;
  text-decoration: none;
  word-break: break-all;
}
.files-md :deep(a:hover) {
  color: #8cbaff;
  text-decoration: underline;
}
.files-md :deep(blockquote) {
  margin: 8px 0;
  padding: 4px 10px;
  border-left: 3px solid rgba(127, 127, 127, 0.35);
  color: rgba(255, 255, 255, 0.72);
}
.files-md :deep(table) {
  border-collapse: collapse;
}
.files-md :deep(th),
.files-md :deep(td) {
  border: 1px solid rgba(127, 127, 127, 0.28);
  padding: 4px 8px;
}
</style>
