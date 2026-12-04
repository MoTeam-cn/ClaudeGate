<script setup lang="ts">
import { computed, h, onMounted } from "vue";
import { useI18n } from "vue-i18n";
import {
  NAlert, NButton, NCard, NDataTable, NPopconfirm, NSpace, NTag, NText
} from "naive-ui";
import type { DataTableColumns } from "naive-ui";

import PageHeader from "../components/PageHeader.vue";
import CopyField from "../components/CopyField.vue";
import { useAction, useAsync } from "../composables/useAsync";
import { get, post, del } from "../api/client";

interface TemplateRow {
  id: string;
  name: string;
  version: string;
  description: string;
  author: string;
  builtin: boolean;
  active: boolean;
  mount: string;
}

interface TemplatesPayload {
  active: string;
  userDir: string;
  templates: TemplateRow[];
}

const { t } = useI18n();
const { data, loading, error, run } = useAsync(() => get<TemplatesPayload>("/templates"));
const load = (): Promise<unknown> => run();
const { isBusy, exec } = useAction();

const rows = computed(() => data.value?.templates ?? []);

async function activate(row: TemplateRow): Promise<void> {
  const r = await exec("act:" + row.id, async () => {
    await post("/templates/" + row.id + "/activate");
    return row.mount;
  }, { success: "templates.activated" });
  if (r.ok && r.value) {
    await load();
    /* 直接跳到新模板 —— 后端只改了一个设置，界面得自己换 */
    location.href = r.value;
  }
}

async function unregister(row: TemplateRow): Promise<void> {
  const r = await exec("del:" + row.id, () => del("/templates/" + row.id), { success: "common.deleted" });
  if (r.ok) await load();
}

const columns = computed<DataTableColumns<TemplateRow>>(() => [
  {
    title: "id",
    key: "id",
    width: 150,
    render: (r) => h("div", { style: "display:flex;align-items:center;gap:6px" }, [
      h("span", { class: "cg-mono" }, r.id),
      r.active ? h(NTag, { size: "tiny", type: "success" }, { default: () => t("templates.active") }) : null
    ])
  },
  { title: t("keys.name"), key: "name", minWidth: 150 },
  {
    title: t("templates.source"),
    key: "builtin",
    width: 96,
    render: (r) => h(NTag, { size: "small", type: r.builtin ? "info" : "default" }, {
      default: () => (r.builtin ? t("templates.builtin") : t("templates.user"))
    })
  },
  { title: t("templates.version"), key: "version", width: 96 },
  {
    title: t("templates.mount"),
    key: "mount",
    minWidth: 200,
    render: (r) => h("a", { href: r.mount, class: "cg-mono" }, r.mount)
  },
  { title: t("templates.author"), key: "author", width: 120 },
  {
    title: t("common.actions"),
    key: "act",
    width: 210,
    align: "right",
    render: (r) => h(NSpace, { justify: "end", size: "small" }, {
      default: () => [
        h(NButton, {
          size: "tiny",
          type: r.active ? "primary" : "default",
          disabled: r.active,
          loading: isBusy("act:" + r.id),
          onClick: () => void activate(r)
        }, { default: () => (r.active ? t("templates.active") : t("templates.activate")) }),
        r.builtin
          ? null
          : h(NPopconfirm, { onPositiveClick: () => void unregister(r) }, {
              trigger: () => h(NButton, { size: "tiny", type: "error" }, { default: () => t("templates.remove") }),
              default: () => t("templates.removeConfirm")
            })
      ]
    })
  }
]);

onMounted(() => void load());
</script>

<template>
  <page-header :title="t('templates.title')" :subtitle="t('templates.subtitle')" :loading="loading" :error="!!error" />

  <n-card size="small" :title="t('templates.activeHint', { id: data?.active ?? '-' })">
    <n-data-table :columns="columns" :data="rows" :loading="loading" :bordered="false" size="small"
      :row-key="(r: TemplateRow) => r.id" />
  </n-card>

  <n-card size="small" :title="t('templates.howTitle')" style="margin-top: 12px;">
    <n-space vertical size="small">
      <n-text depth="3" style="font-size: 13px;">1. {{ t('templates.how1') }}</n-text>
      <copy-field :value="data?.userDir ?? ''" />
      <n-text depth="3" style="font-size: 13px;">2. {{ t('templates.how2') }}</n-text>
      <n-text depth="3" style="font-size: 13px;">3. {{ t('templates.how3') }}</n-text>
      <n-alert type="info" :bordered="false" style="font-size: 12px;">
        {{ t('templates.userDir') }}: <span class="cg-mono">{{ data?.userDir }}</span>
      </n-alert>
      <n-button size="small" quaternary :loading="loading" @click="load">{{ t('common.refresh') }}</n-button>
    </n-space>
  </n-card>
</template>
