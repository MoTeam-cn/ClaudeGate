<script setup lang="ts">
import { jsonOf, keyOf, baseUrl } from "./logic";
import { copyText } from "@/utils/clipboard";
import { toast } from "@/ui";
import { computed, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { NAlert, NButton, NCard, NEmpty, NSkeleton, NTag } from "naive-ui";

import CopyField from "@/components/CopyField.vue";
import TryItOut from "./parts/TryItOut.vue";
import { apiBasePath, http } from "@/api/client";

/**
 * API 文档。
 *
 * 数据来自 /api/openapi.json（唯一真源在 packages/core/src/admin/api-spec.ts）。
 * 每条能展开看：说明、路径/查询参数、请求示例、响应示例、curl。
 * 示例就是规范里的 example —— Swagger UI 里看到的也是同一份。
 */
interface Operation {
  summary?: string;
  description?: string;
  tags?: string[];
  parameters?: Array<{ name: string; in: string; required?: boolean }>;
  requestBody?: { content?: Record<string, { example?: unknown }> };
  responses?: Record<string, { content?: Record<string, { example?: unknown }> }>;
}
type PathItem = Record<string, Operation | undefined>;
interface GroupMeta {
  id: string;
  name: Record<string, string>;
}
interface SpecDoc {
  paths?: Record<string, PathItem>;
  "x-groups"?: GroupMeta[];
}

interface Row {
  group: string;
  method: string;
  path: string;
  op: Operation;
}

const { t, locale } = useI18n();
const doc = ref<SpecDoc | null>(null);
const loading = ref(true);
const err = ref("");
const open = ref<Set<string>>(new Set());
const copiedKey = ref("");

const METHOD_ORDER = ["get", "post", "patch", "delete"];
const METHOD_TYPE: Record<string, "success" | "info" | "warning" | "error" | "default"> = {
  get: "info",
  post: "success",
  patch: "warning",
  delete: "error"
};

const rows = computed<Row[]>(() => {
  const paths = doc.value?.paths ?? {};
  const out: Row[] = [];
  for (const [p, item] of Object.entries(paths)) {
    for (const m of METHOD_ORDER) {
      const op = item[m];
      if (op) out.push({ group: op.tags?.[0] ?? "other", method: m.toUpperCase(), path: p, op });
    }
  }
  return out.sort((a, b) => a.path.localeCompare(b.path));
});

const groupMeta = computed(() => {
  const list = doc.value?.["x-groups"] ?? [];
  return {
    order: new Map(list.map((g, i) => [g.id, i])),
    label: new Map(list.map((g) => [g.id, g.name?.[locale.value] ?? g.name?.["zh-CN"] ?? g.id]))
  };
});

const grouped = computed(() => {
  const map = new Map<string, Row[]>();
  for (const r of rows.value) {
    const list = map.get(r.group) ?? [];
    list.push(r);
    map.set(r.group, list);
  }
  const { order, label } = groupMeta.value;
  return [...map.entries()]
    .map(([id, items]) => ({ id, title: label.get(id) ?? id, items }))
    .sort((a, b) => (order.get(a.id) ?? 99) - (order.get(b.id) ?? 99));
});

function toggle(r: Row): void {
  const k = keyOf(r);
  const next = new Set(open.value);
  if (next.has(k)) next.delete(k);
  else next.add(k);
  open.value = next;
}

function reqExample(r: Row): string {
  const ex = r.op.requestBody?.content?.["application/json"]?.example;
  return ex === undefined ? "" : jsonOf(ex);
}
function resExample(r: Row): string {
  const ex = r.op.responses?.["200"]?.content?.["application/json"]?.example;
  return ex === undefined ? "" : jsonOf(ex);
}

/** 生成一条能直接粘到终端跑的 curl（票据留占位符，别把真票据抄进文档） */
function curlOf(r: Row): string {
  const body = reqExample(r);
  const parts = ["curl -X " + r.method + " '" + baseUrl() + r.path + "'", "-H 'Authorization: Bearer <ticket>'"];
  if (body) parts.push("-H 'Content-Type: application/json'", "-d '" + body.replace(/\n\s*/g, " ") + "'");
  return parts.join(" \\\n  ");
}

const rawUrl = computed(() => baseUrl() + apiBasePath() + "/openapi.json");

async function copy(text: string, key: string): Promise<void> {
  const ok = await copyText(text);
  if (!ok) { toast.warning(t("common.copyFailed")); return; }
  copiedKey.value = key;
  setTimeout(() => { if (copiedKey.value === key) copiedKey.value = ""; }, 1500);
}

onMounted(async () => {
  loading.value = true;
  try {
    /*
     * 走统一的 axios 实例而不是裸 fetch —— 这样签名头（X-Sign / X-Timestamp / X-Nonce）
     * 会被拦截器自动带上。裸 fetch 在签名模式下必然 401。
     * 这个地址返回裸的 OpenAPI 文档（不走 { code, data } 信封），所以直接拿 data。
     */
    const res = await http.request<SpecDoc>({ url: "/openapi.json", method: "GET", validateStatus: () => true });
    if (res.status >= 400) throw new Error("HTTP " + res.status);
    doc.value = res.data;
  } catch (e) {
    err.value = e instanceof Error ? e.message : String(e);
  } finally {
    loading.value = false;
  }
});
</script>

<template>
  <div class="page">
    <n-card size="small" :title="t('apiDocs.title')">
      <div class="dim" style="font-size: 12.5px; line-height: 1.7;">{{ t("apiDocs.intro") }}</div>
      <div style="margin-top: 10px;">
        <div class="field-label">{{ t("apiDocs.specUrl") }}</div>
        <copy-field :value="rawUrl" />
      </div>
      <div class="dim" style="font-size: 12px; margin-top: 8px;">{{ t("apiDocs.swaggerHint") }}</div>
    </n-card>

    <n-alert v-if="err" type="error" :bordered="false">{{ err }}</n-alert>
    <n-skeleton v-if="loading" text :repeat="6" />

    <template v-else-if="grouped.length">
      <n-card v-for="g in grouped" :key="g.id" size="small" :title="g.title" class="api-group">
        <div v-for="it in g.items" :key="keyOf(it)" class="api-item">
          <div class="api-row" @click="toggle(it)">
            <n-tag size="tiny" :type="METHOD_TYPE[it.method.toLowerCase()] ?? 'default'" :bordered="false" class="api-method">
              {{ it.method }}
            </n-tag>
            <span class="mono api-path">{{ it.path }}</span>
            <span class="dim api-summary">{{ it.op.summary }}</span>
            <span class="api-caret" :class="{ 'is-open': open.has(keyOf(it)) }">▾</span>
          </div>

          <div v-if="open.has(keyOf(it))" class="api-detail">
            <div v-if="it.op.description" class="dim api-note">{{ it.op.description }}</div>

            <div v-if="it.op.parameters?.length" class="api-block">
              <div class="field-label">{{ t("apiDocs.params") }}</div>
              <div class="mono api-params">
                <span v-for="p in it.op.parameters" :key="p.in + p.name" class="api-param">
                  {{ p.name }}<span class="dim"> · {{ p.in }}{{ p.required ? " · 必填" : "" }}</span>
                </span>
              </div>
            </div>

            <div v-if="reqExample(it)" class="api-block">
              <div class="api-block-head">
                <span class="field-label">{{ t("apiDocs.requestExample") }}</span>
                <n-button text size="tiny" @click="copy(reqExample(it), 'req' + keyOf(it))">
                  {{ copiedKey === "req" + keyOf(it) ? t("apiDocs.copied") : t("apiDocs.copy") }}
                </n-button>
              </div>
              <pre class="mono api-code">{{ reqExample(it) }}</pre>
            </div>

            <div v-if="resExample(it)" class="api-block">
              <div class="api-block-head">
                <span class="field-label">{{ t("apiDocs.responseExample") }}</span>
                <n-button text size="tiny" @click="copy(resExample(it), 'res' + keyOf(it))">
                  {{ copiedKey === "res" + keyOf(it) ? t("apiDocs.copied") : t("apiDocs.copy") }}
                </n-button>
              </div>
              <pre class="mono api-code">{{ resExample(it) }}</pre>
            </div>

            <div class="api-block">
              <div class="api-block-head">
                <span class="field-label">{{ t("apiDocs.curl") }}</span>
                <n-button text size="tiny" @click="copy(curlOf(it), 'curl' + keyOf(it))">
                  {{ copiedKey === "curl" + keyOf(it) ? t("apiDocs.copied") : t("apiDocs.copy") }}
                </n-button>
              </div>
              <pre class="mono api-code">{{ curlOf(it) }}</pre>
            </div>

            <try-it-out :endpoint="it" />
          </div>
        </div>
      </n-card>
    </template>

    <n-empty v-else :description="t('common.empty')" style="padding: 40px 0;" />
  </div>
</template>

