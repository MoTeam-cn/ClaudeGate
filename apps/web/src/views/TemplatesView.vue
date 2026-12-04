<script setup lang="ts">
import { computed, h, onMounted } from "vue";
import { useI18n } from "vue-i18n";
import {
  NAlert, NButton, NCard, NDataTable, NPopconfirm, NSpace, NSwitch, NTag, NText
} from "naive-ui";
import type { DataTableColumns } from "naive-ui";

import PageTitle from "../components/layout/PageTitle.vue";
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
  /** 允许被激活吗；停用的模板只能看不能切 */
  enabled: boolean;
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
  const r = await exec("act:" + row.id, () => post("/templates/" + row.id + "/activate"), { success: "templates.activated" });
  /*
   * 所有模板共用同一个地址，切换只是后端改了个设置 ——
   * 地址不变，必须整页重载才会换成另一套产物。
   */
  if (r.ok) location.reload();
}

async function toggle(row: TemplateRow): Promise<void> {
  const r = await exec("en:" + row.id, () =>
    post("/templates/" + row.id + "/enabled", { enabled: !row.enabled }),
    { success: row.enabled ? "templates.disabledHint" : "templates.enabledHint" });
  if (r.ok) await load();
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
    /* 地址对所有模板都一样，这里显示的是「能不能被切过去」 */
    title: t("templates.available"),
    key: "enabled",
    width: 110,
    render: (r) => h(NSwitch, {
      value: r.enabled,
      size: "small",
      loading: isBusy("en:" + r.id),
      /* 正在用的那个停不掉（后端也会拒），不如直接禁掉减少一次报错 */
      disabled: r.active,
      onUpdateValue: () => void toggle(r)
    })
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
          disabled: r.active || !r.enabled,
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
  <page-title :title="t('templates.title')" :subtitle="t('templates.subtitle')" />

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
