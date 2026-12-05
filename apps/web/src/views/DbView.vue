<script setup lang="ts">
import { computed, h, onMounted, onUnmounted, ref } from "vue";
import type { VNodeChild } from "vue";
import { useI18n } from "vue-i18n";
import { NAlert, NButton, NCard, NDataTable, NEmpty, NModal, NSpace, NTag } from "naive-ui";
import { basicSetup } from "codemirror";
import { EditorView, keymap } from "@codemirror/view";
import { EditorState } from "@codemirror/state";
import { sql, SQLite } from "@codemirror/lang-sql";

import { ApiError, get, post } from "@/api/client";
import { useTableHeight } from "@/composables/useTableHeight";
import { tableScrollX } from "@/utils/table";

interface ColumnInfo {
  name: string;
  type: string;
  pk: boolean;
  notnull: boolean;
  dflt: string | null;
}
interface TableInfo {
  name: string;
  type: string;
  rows: number;
  columns: ColumnInfo[];
}
interface SchemaPayload {
  tables: TableInfo[];
  file: string;
  /** 服务端是否允许写（PANEL_DB_WRITE） */
  writable: boolean;
  /** 当前连接是否回环/HTTPS —— 决定结果是否脱敏 */
  safeTransport: boolean;
}
interface QueryResult {
  kind: "read" | "write";
  columns: string[];
  rows: unknown[][];
  rowsAffected: number;
  truncated: boolean;
  masked: boolean;
  elapsedMs: number;
}
interface ResultRow {
  i: number;
  cells: unknown[];
}

const { t } = useI18n();

const schema = ref<SchemaPayload | null>(null);
const active = ref("");
const result = ref<QueryResult | null>(null);
const errorText = ref("");
const running = ref(false);
const confirmState = ref({ show: false, sql: "" });

const DEFAULT_SQL = "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name";
const tableMaxH = useTableHeight(430);

/* ---------------- 编辑器 ---------------- */

const editorHost = ref<HTMLElement | null>(null);
let view: EditorView | null = null;

/** 透明背景 + 继承前景色，好跟 naive-ui 的明暗主题共存 */
const editorTheme = EditorView.theme({
  "&": { backgroundColor: "transparent", fontSize: "12.5px" },
  "&.cm-focused": { outline: "none" },
  ".cm-content": {
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
    padding: "6px 0",
    color: "inherit"
  },
  ".cm-gutters": { backgroundColor: "transparent", border: "none", color: "inherit", opacity: "0.45" },
  ".cm-scroller": { maxHeight: "190px", overflow: "auto" },
  ".cm-activeLine": { backgroundColor: "transparent" },
  ".cm-activeLineGutter": { backgroundColor: "transparent" }
});

function text(): string {
  return view ? view.state.doc.toString() : DEFAULT_SQL;
}

function setText(next: string): void {
  if (!view) return;
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: next } });
}

onMounted(() => {
  if (!editorHost.value) return;
  view = new EditorView({
    state: EditorState.create({
      doc: DEFAULT_SQL,
      extensions: [
        basicSetup,
        sql({ dialect: SQLite }),
        editorTheme,
        keymap.of([{ key: "Mod-Enter", run: () => { void runQuery(); return true; } }])
      ]
    }),
    parent: editorHost.value
  });
});

onUnmounted(() => {
  view?.destroy();
  view = null;
});

/* ---------------- 执行 ---------------- */

/** 只看首关键字判断「这条可能有副作用」，用来决定要不要弹确认框 */
function looksLikeWrite(s: string): boolean {
  return /^\s*(insert|update|delete|replace)\b/i.test(s.replace(/\/\*[\s\S]*?\*\//g, " "));
}

async function runQuery(confirm = false): Promise<void> {
  const statement = text().trim();
  if (!statement) return;
  running.value = true;
  errorText.value = "";
  try {
    result.value = await post<QueryResult>("/db/query", { sql: statement, confirm });
  } catch (e) {
    const msg = e instanceof ApiError ? e.msg : String(e);
    /* 后端要求二次确认时，把原语句摆到弹窗里，让人看清楚再点 */
    if (!confirm && looksLikeWrite(statement) && /确认|confirm/i.test(msg)) {
      confirmState.value = { show: true, sql: statement };
    } else {
      errorText.value = msg;
    }
  } finally {
    running.value = false;
  }
}

function pick(info: TableInfo): void {
  active.value = info.name;
  setText('SELECT * FROM "' + info.name + '" LIMIT 100');
  void runQuery();
}

async function loadSchema(): Promise<void> {
  try {
    schema.value = await get<SchemaPayload>("/db/schema");
  } catch (e) {
    errorText.value = e instanceof ApiError ? e.msg : String(e);
  }
}

onMounted(() => void loadSchema());

/* ---------------- 结果表 ---------------- */

function renderCell(v: unknown): VNodeChild {
  if (v === null || v === undefined) return h("span", { class: "cell-sub" }, "NULL");
  if (typeof v === "object") return h("span", { class: "mono" }, JSON.stringify(v));
  return h("span", { class: "mono" }, String(v));
}

const rows = computed<ResultRow[]>(() =>
  (result.value?.rows ?? []).map((cells, i) => ({ i, cells }))
);

const columns = computed(() =>
  (result.value?.columns ?? []).map((name, idx) => ({
    title: name,
    key: String(idx),
    minWidth: 120,
    ellipsis: { tooltip: true },
    render: (row: ResultRow) => renderCell(row.cells[idx])
  }))
);

/* 保留这个下限：n-data-table 靠它建立内部滚动容器，表格宽了也只会自己在卡片里滚 */
const scrollX = computed(() => tableScrollX(columns.value as never, 640));
</script>

<template>
  <div class="page">
    <div class="db-layout">
      <n-card size="small" :title="t('db.tables')" class="db-side">
        <template #header-extra>
          <n-tag v-if="schema" size="tiny" :bordered="false" :type="schema.writable ? 'warning' : 'default'">
            {{ schema.writable ? t("db.writable") : t("db.readonly") }}
          </n-tag>
        </template>
        <div class="db-list">
          <div
            v-for="info in schema?.tables ?? []"
            :key="info.name"
            class="db-item"
            :class="{ active: active === info.name }"
            @click="pick(info)"
          >
            <span class="mono">{{ info.name }}</span>
            <span class="cell-sub">{{ info.rows }}</span>
          </div>
        </div>
      </n-card>

      <div class="db-main">
        <n-card size="small" :title="t('db.editor')">
          <template #header-extra>
            <n-space align="center" :size="6">
              <n-tag v-if="result?.masked" size="tiny" :bordered="false" type="warning">
                {{ t("db.masked") }}
              </n-tag>
              <n-button size="small" type="primary" :loading="running" @click="runQuery()">
                {{ t("db.run") }}
              </n-button>
            </n-space>
          </template>
          <div ref="editorHost" class="db-editor"></div>
          <div class="cell-sub" style="margin-top: 6px">{{ t("db.runHint") }}</div>
        </n-card>

        <n-alert
          v-if="errorText"
          type="error"
          :bordered="false"
          closable
          style="margin-top: 10px"
          @close="errorText = ''"
        >
          {{ errorText }}
        </n-alert>

        <n-card size="small" :title="t('db.result')" style="margin-top: 10px">
          <template #header-extra>
            <span v-if="result" class="cell-sub">
              {{ t("db.meta", { n: result.rows.length, ms: result.elapsedMs }) }}
              <template v-if="result.truncated"> · {{ t("db.truncated") }}</template>
              <template v-if="result.kind === 'write'">
                · {{ t("db.affected", { n: result.rowsAffected }) }}
              </template>
            </span>
          </template>
          <n-empty v-if="!result" :description="t('db.empty')" />
          <n-data-table
            v-else
            :columns="columns"
            :data="rows"
            :row-key="(r: ResultRow) => r.i"
            size="small"
            :bordered="false"
            :max-height="tableMaxH"
            :scroll-x="scrollX"
          />
        </n-card>
      </div>
    </div>

    <n-modal v-model:show="confirmState.show" preset="card" :title="t('db.confirmTitle')" style="max-width: 560px">
      <div class="cell-sub">{{ t("db.confirmHint") }}</div>
      <pre class="mono db-sql">{{ confirmState.sql }}</pre>
      <template #footer>
        <n-space justify="end">
          <n-button size="small" @click="confirmState.show = false">{{ t("common.cancel") }}</n-button>
          <n-button
            size="small"
            type="error"
            @click="
              confirmState.show = false;
              runQuery(true);
            "
          >
            {{ t("db.confirmRun") }}
          </n-button>
        </n-space>
      </template>
    </n-modal>
  </div>
</template>

<style scoped>
.db-layout {
  display: grid;
  grid-template-columns: 240px minmax(0, 1fr);
  gap: 10px;
  align-items: start;
}
@media (max-width: 900px) {
  .db-layout {
    /* 窄屏堆成一列。必须是 minmax(0, 1fr)：纯 1fr 有 min-content 下限，
       里面的宽表会把整页撑出横向滚动条 */
    grid-template-columns: minmax(0, 1fr);
  }
}
.db-list {
  max-height: 60vh;
  overflow: auto;
}
.db-item {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  padding: 4px 8px;
  border-radius: 6px;
  cursor: pointer;
  font-size: 12.5px;
}
.db-item:hover {
  background: rgba(127, 127, 127, 0.12);
}
.db-item.active {
  background: rgba(76, 141, 255, 0.18);
}
.db-editor {
  border: 1px solid rgba(127, 127, 127, 0.24);
  border-radius: 8px;
  padding: 2px 6px;
  min-height: 76px;
}
.db-sql {
  margin: 8px 0 0;
  padding: 8px 10px;
  border-radius: 8px;
  background: rgba(127, 127, 127, 0.12);
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 200px;
  overflow: auto;
}
</style>
