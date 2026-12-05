<script setup lang="ts">
import { computed, onMounted } from "vue";
import { useRouter } from "vue-router";
import { useI18n } from "vue-i18n";
import {
  NAlert, NButton, NCard, NEmpty, NGi, NGrid, NIcon, NTag, NSwitch, NTooltip
} from "naive-ui";
import { LayersOutline, RefreshOutline } from "@vicons/ionicons5";

import CopyField from "@/components/CopyField.vue";
import { useAction, useAsync } from "@/composables/useAsync";
import { dialogBox } from "@/ui";
import { get, post, del } from "@/api/client";

interface TemplateRow {
  id: string;
  /** 后端按默认语言解析好的，只在拿不到 i18n 表时兜底 */
  name: string;
  version: string;
  description: string;
  /** manifest 里的多语言表：{ "zh-CN": "…", "en-US": "…" } */
  nameI18n: Record<string, string>;
  descriptionI18n: Record<string, string>;
  /** 注册是否合格（manifest 少写一种语言就不合格） */
  valid: boolean;
  invalidReason: string;
  author: string;
  builtin: boolean;
  active: boolean;
  enabled: boolean;
}

interface TemplatesPayload {
  active: string;
  userDir: string;
  templates: TemplateRow[];
}

/**
 * 模板。
 *
 * 所有模板共用同一个地址，用哪个是后端一个设置项 —— URL 里不出现模板 id。
 * 所以这里做成卡片墙而不是表格：每张卡是一个可以「换上去」的整套前端，
 * 切换按钮就在卡上，比在一行里找操作更直观。
 *
 * 停用的模板只是不能切，产物还在盘上。
 */
const { t } = useI18n();
const { data, loading, run } = useAsync(() => get<TemplatesPayload>("/templates"));
const load = (): Promise<unknown> => run();
const { isBusy, exec } = useAction();
const dialog = dialogBox.api;

const rows = computed(() => data.value?.templates ?? []);

const { locale } = useI18n();

/**
 * 模板名字/描述按**当前界面语言**取。
 * 后端强制 manifest 双语，所以这里基本不会落到兜底；内置模板或老模板才可能缺。
 */
function tplName(r: TemplateRow): string {
  return r.nameI18n?.[locale.value] ?? r.nameI18n?.["zh-CN"] ?? r.name;
}
function tplDesc(r: TemplateRow): string {
  return r.descriptionI18n?.[locale.value] ?? r.descriptionI18n?.["zh-CN"] ?? r.description;
}

async function activate(row: TemplateRow): Promise<void> {
  const r = await exec("act:" + row.id, () => post("/templates/" + row.id + "/activate"), { success: "templates.activated" });
  /* 地址不变，必须整页重载才会换成另一套产物 */
  if (r.ok) location.reload();
}

async function toggle(row: TemplateRow): Promise<void> {
  const r = await exec("en:" + row.id, () =>
    post("/templates/" + row.id + "/enabled", { enabled: !row.enabled }),
    { success: row.enabled ? "templates.disabledHint" : "templates.enabledHint" });
  if (r.ok) await load();
}

function unregister(row: TemplateRow): void {
  dialog.warning({
    title: t("templates.remove"),
    content: t("templates.removeConfirm"),
    positiveText: t("common.delete"),
    negativeText: t("common.cancel"),
    onPositiveClick: async () => {
      const r = await exec("del:" + row.id, () => del("/templates/" + row.id), { success: "common.deleted" });
      if (r.ok) await load();
    }
  });
}

/** 给「怎么做一个模板」用的示例：字段名字必须跟后端要求一致，别写错 */
const manifestExample = JSON.stringify(
  {
    id: "my-console",
    version: "1.0.0",
    author: "you",
    name: { "zh-CN": "我的控制台", "en-US": "My console" },
    description: { "zh-CN": "一句话说明", "en-US": "One-line description" }
  },
  null,
  2
);

/**
 * 打开仓库里的文档。
 * 面板自带一个只读的「文件」页，直接路由过去把那份 md 打开 ——
 * 不用外链、也不用等谁去磁盘上找。
 */
const router = useRouter();
function openDoc(file: string): void {
  void router.push({ path: "/files", query: { root: "docs", path: file } });
}

onMounted(() => void load());
</script>

<template>
  <div class="page">
    <n-space align="center" justify="space-between">
      <span class="dim" style="font-size: 12.5px;">{{ t("templates.activeHint", { id: data?.active ?? "-" }) }}</span>
      <div class="spacer" />
      <n-button size="small" quaternary :loading="loading" @click="load">
        <template #icon><n-icon :component="RefreshOutline" /></template>
        {{ t("common.refresh") }}
      </n-button>
    </n-space>

    <n-grid v-if="rows.length" cols="1 620:2 1080:3" responsive="screen" :x-gap="14" :y-gap="14" item-responsive>
      <n-gi v-for="r in rows" :key="r.id">
        <n-card size="small" :class="{ 'tpl-active': r.active, 'tpl-off': !r.enabled }" hoverable>
          <div class="tpl-head">
            <n-icon :component="LayersOutline" :size="18" class="dim" />
            <strong class="tpl-name">{{ tplName(r) }}</strong>
            <n-tag v-if="r.active" size="tiny" type="success" :bordered="false">{{ t("templates.active") }}</n-tag>
            <n-tooltip v-if="!r.valid">
              <template #trigger>
                <n-tag size="tiny" type="error" :bordered="false">{{ t("templates.invalid") }}</n-tag>
              </template>
              {{ r.invalidReason }}
            </n-tooltip>
            <div class="spacer" />
            <n-tooltip>
              <template #trigger>
                <n-switch
                  :value="r.enabled"
                  size="small"
                  :loading="isBusy('en:' + r.id)"
                  :disabled="r.active"
                  @update:value="() => toggle(r)"
                />
              </template>
              {{ r.active ? t("templates.enabledHint") : t("templates.available") }}
            </n-tooltip>
          </div>

          <div class="tpl-meta">
            <span class="mono dim">{{ r.id }}</span>
            <span class="faint">·</span>
            <span class="mono faint">v{{ r.version }}</span>
            <span class="faint">·</span>
            <n-tag size="tiny" :bordered="false" :type="r.builtin ? 'info' : 'default'">
              {{ r.builtin ? t("templates.builtin") : t("templates.user") }}
            </n-tag>
          </div>

          <div class="tpl-desc dim">{{ tplDesc(r) || "—" }}</div>
          <n-alert v-if="!r.valid" type="error" :bordered="false" style="margin-top: 8px; font-size: 12px;">
            {{ r.invalidReason }}
          </n-alert>

          <div class="tpl-actions">
            <span class="faint" style="font-size: 11.5px;">{{ r.author }}</span>
            <div class="spacer" />
            <n-button
              v-if="!r.builtin"
              size="tiny"
              quaternary
              type="error"
              :disabled="r.active"
              :loading="isBusy('del:' + r.id)"
              @click="unregister(r)"
            >
              {{ t("templates.remove") }}
            </n-button>
            <n-button
              size="tiny"
              :type="r.active ? 'default' : 'primary'"
              :disabled="r.active || !r.enabled"
              :loading="isBusy('act:' + r.id)"
              @click="activate(r)"
            >
              {{ r.active ? t("templates.active") : t("templates.activate") }}
            </n-button>
          </div>
        </n-card>
      </n-gi>
    </n-grid>

    <n-empty v-else :description="t('common.empty')" style="padding: 40px 0;" />

    <n-card size="small" :title="t('templates.howTitle')">
      <div class="stack">
        <div class="how-intro">{{ t("templates.howIntro") }}</div>

        <div class="how-step">
          <span class="how-num">1</span>
          <div class="how-body">
            <div>{{ t("templates.how1") }}</div>
            <copy-field :value="data?.userDir ?? ''" />
          </div>
        </div>

        <div class="how-step">
          <span class="how-num">2</span>
          <div class="how-body">{{ t("templates.how2") }}</div>
        </div>

        <div class="how-step">
          <span class="how-num">3</span>
          <div class="how-body">
            <div>{{ t("templates.how3") }}</div>
            <div class="field-label" style="margin-top: 8px;">{{ t("templates.manifestExample") }}</div>
            <pre class="mono how-code">{{ manifestExample }}</pre>
          </div>
        </div>

        <div class="how-step">
          <span class="how-num">4</span>
          <div class="how-body">{{ t("templates.how4") }}</div>
        </div>

        <div class="faint" style="font-size: 12px;">
          {{ t("templates.docsHint") }}
          <n-button text type="primary" size="tiny" @click="openDoc('templates.md')">
            {{ t("templates.readDoc") }}
          </n-button>
        </div>
      </div>
    </n-card>
  </div>
</template>

<style scoped>
.how-intro {
  font-size: 12.5px;
  line-height: 1.65;
  color: var(--cg-dim, rgba(255, 255, 255, 0.72));
}
.how-step {
  display: flex;
  gap: 10px;
  align-items: flex-start;
}
.how-num {
  flex: 0 0 18px;
  height: 18px;
  line-height: 18px;
  text-align: center;
  border-radius: 50%;
  font-size: 11px;
  background: rgba(127, 127, 127, 0.22);
  margin-top: 2px;
}
.how-body {
  flex: 1;
  min-width: 0;
  font-size: 12.5px;
  line-height: 1.65;
}
.how-code {
  margin: 6px 0 0;
  padding: 10px;
  border-radius: 8px;
  background: rgba(127, 127, 127, 0.12);
  font-size: 11.5px;
  line-height: 1.55;
  overflow: auto;
  white-space: pre;
}
.tpl-head {
  display: flex;
  align-items: center;
  gap: 8px;
}
.tpl-name {
  font-size: 14px;
  font-weight: 600;
}
.tpl-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 8px;
  font-size: 11.5px;
  flex-wrap: wrap;
}
.tpl-desc {
  margin-top: 10px;
  font-size: 12.5px;
  min-height: 34px;
  line-height: 1.5;
}
.tpl-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 12px;
}
/* 正在用的那张描个边，一眼能看出「现在跑的是这个」 */
.tpl-active {
  border-color: rgba(52, 211, 153, 0.5) !important;
}
.tpl-off {
  opacity: 0.6;
}
</style>
