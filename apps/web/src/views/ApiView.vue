<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { NAlert, NButton, NCard, NEmpty, NSkeleton, NTag, NTooltip } from "naive-ui";

import CopyField from "@/components/CopyField.vue";
import { getTicket } from "@/api/client";

/**
 * API 文档。
 *
 * 数据直接来自 /api/openapi.json —— 后端的 packages/core/src/admin/api-spec.ts 是唯一真源，
 * 这一页只负责按分组渲染，不再维护第二份清单。
 */
interface Operation {
  summary?: string;
  description?: string;
  tags?: string[];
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

const { t, locale } = useI18n();
const doc = ref<SpecDoc | null>(null);
const loading = ref(true);
const err = ref("");

const METHOD_ORDER = ["get", "post", "patch", "delete"];
const METHOD_TYPE: Record<string, "success" | "info" | "warning" | "error" | "default"> = {
  get: "info",
  post: "success",
  patch: "warning",
  delete: "error"
};

const rows = computed(() => {
  const paths = doc.value?.paths ?? {};
  const out: Array<{ group: string; method: string; path: string; summary: string }> = [];
  for (const [p, item] of Object.entries(paths)) {
    for (const m of METHOD_ORDER) {
      const op = item[m];
      if (!op) continue;
      out.push({
        group: op.tags?.[0] ?? "other",
        method: m.toUpperCase(),
        path: p,
        summary: op.summary ?? ""
      });
    }
  }
  /* 按分组名排，组内按路径 */
  return out.sort((a, b) => (a.group === b.group ? a.path.localeCompare(b.path) : a.group.localeCompare(b.group)));
});

/** 分组顺序与组名都来自规范里的 x-groups，前端不另存一份 */
const groupMeta = computed(() => {
  const list = doc.value?.["x-groups"] ?? [];
  const order = new Map(list.map((g, i) => [g.id, i]));
  const label = new Map(list.map((g) => [g.id, g.name[locale.value] ?? g.name["zh-CN"] ?? g.id]));
  return { order, label };
});

const grouped = computed(() => {
  const map = new Map<string, typeof rows.value>();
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

const rawUrl = computed(() => (typeof location === "undefined" ? "" : location.origin + "/api/openapi.json"));

/**
 * 直接 fetch，不走 api/client 的封装 —— 那个封装会解信封 { code, data, ... }，
 * 而 /api/openapi.json 返回的是**裸的 OpenAPI 文档**（不然 Swagger UI 吃不了）。
 */
onMounted(async () => {
  loading.value = true;
  try {
    const res = await fetch("/api/openapi.json", {
      headers: { authorization: "Bearer " + getTicket() }
    });
    if (!res.ok) throw new Error("HTTP " + res.status);
    doc.value = (await res.json()) as { paths?: Record<string, PathItem> };
  } catch (e) {
    err.value = e instanceof Error ? e.message : String(e);
  } finally {
    loading.value = false;
  }
});
</script>

<template>
  <div class="page">
    <n-card size="small" :title="t('api.title')">
      <div class="dim" style="font-size: 12.5px; line-height: 1.7;">
        {{ t("apiDocs.intro") }}
      </div>
      <div style="margin-top: 8px;">
        <div class="field-label">{{ t("apiDocs.specUrl") }}</div>
        <copy-field :value="rawUrl" />
      </div>
      <div class="dim" style="font-size: 12px; margin-top: 8px;">{{ t("apiDocs.swaggerHint") }}</div>
    </n-card>

    <n-alert v-if="err" type="error" :bordered="false">{{ err }}</n-alert>
    <n-skeleton v-if="loading" text :repeat="6" />

    <template v-else-if="grouped.length">
      <n-card v-for="g in grouped" :key="g.id" size="small" :title="g.title" class="api-group">
        <div class="api-row" v-for="it in g.items" :key="it.method + it.path">
          <n-tag size="tiny" :type="METHOD_TYPE[it.method.toLowerCase()] ?? 'default'" :bordered="false" class="api-method">
            {{ it.method }}
          </n-tag>
          <n-tooltip>
            <template #trigger>
              <span class="mono api-path">{{ it.path }}</span>
            </template>
            {{ it.summary }}
          </n-tooltip>
          <span class="dim api-summary">{{ it.summary }}</span>
        </div>
      </n-card>
    </template>

    <n-empty v-else :description="t('common.empty')" style="padding: 40px 0;" />
  </div>
</template>

<style scoped>
.api-group + .api-group {
  margin-top: 12px;
}
.api-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 4px 0;
  border-bottom: 1px solid rgba(127, 127, 127, 0.12);
}
.api-row:last-child {
  border-bottom: none;
}
.api-method {
  flex: 0 0 58px;
  text-align: center;
  font-size: 10.5px;
}
.api-path {
  flex: 0 0 auto;
  font-size: 12.5px;
}
.api-summary {
  flex: 1;
  min-width: 0;
  font-size: 12px;
  text-align: right;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>