<script setup lang="ts">
import { h, onMounted, ref } from "vue";
import {
  NButton, NCard, NDataTable, NSwitch, NSpace, NModal, NInput, NSelect, NInputNumber,
  NCheckbox, NForm, NFormItem, NAlert, NTag, NText, NPopconfirm, useMessage
} from "naive-ui";
import type { DataTableColumns } from "naive-ui";
import { get, post, patch, del, errText } from "../api/client";

interface Key {
  id: string; name: string; keyPrefix: string; enabled: boolean;
  fingerprintMode: string; allowedModels: string[]; allowedProtocols: string[];
  quotaEnabled: boolean; rateLimitPerMin: number; dailyRequestLimit: number; dailyTokenLimit: number;
  boundAccountId: string | null; createdAt: number;
  usageToday: { requests: number; tokens: number };
}

const message = useMessage();
const rows = ref<Key[]>([]);
const loading = ref(false);

const showEdit = ref(false);
const editing = ref<Key | null>(null);
const form = ref({
  name: "", fingerprintMode: "claude_code" as "claude_code" | "passthrough",
  quotaEnabled: false, rateLimitPerMin: 0, dailyRequestLimit: 0, dailyTokenLimit: 0,
  allowedModels: "", allowedProtocols: ""
});
const plaintext = ref("");
const showPlain = ref(false);

async function load(): Promise<void> {
  loading.value = true;
  try {
    rows.value = await get<Key[]>("/keys");
  } catch (e) {
    message.error("读取 Key 失败：" + errText(e));
  } finally {
    loading.value = false;
  }
}

function openCreate(): void {
  editing.value = null;
  form.value = {
    name: "", fingerprintMode: "claude_code", quotaEnabled: false,
    rateLimitPerMin: 0, dailyRequestLimit: 0, dailyTokenLimit: 0,
    allowedModels: "", allowedProtocols: ""
  };
  showEdit.value = true;
}

function openEdit(k: Key): void {
  editing.value = k;
  form.value = {
    name: k.name, fingerprintMode: k.fingerprintMode === "passthrough" ? "passthrough" : "claude_code",
    quotaEnabled: k.quotaEnabled, rateLimitPerMin: k.rateLimitPerMin,
    dailyRequestLimit: k.dailyRequestLimit, dailyTokenLimit: k.dailyTokenLimit,
    allowedModels: k.allowedModels.join(", "), allowedProtocols: k.allowedProtocols.join(", ")
  };
  showEdit.value = true;
}

async function save(): Promise<void> {
  const payload = {
    name: form.value.name.trim() || "未命名 Key",
    fingerprintMode: form.value.fingerprintMode,
    quotaEnabled: form.value.quotaEnabled,
    rateLimitPerMin: form.value.rateLimitPerMin,
    dailyRequestLimit: form.value.dailyRequestLimit,
    dailyTokenLimit: form.value.dailyTokenLimit,
    allowedModels: form.value.allowedModels,
    allowedProtocols: form.value.allowedProtocols
  };
  try {
    if (editing.value) {
      await patch("/keys/" + editing.value.id, payload);
      message.success("已保存");
    } else {
      const r = await post<{ key: Key; plaintext: string }>("/keys", payload);
      plaintext.value = r.plaintext;
      showPlain.value = true;
    }
    showEdit.value = false;
    await load();
  } catch (e) {
    message.error("保存失败：" + errText(e));
  }
}

async function resetSecret(k: Key): Promise<void> {
  try {
    const r = await post<{ key: Key; plaintext: string }>("/keys/" + k.id + "/reset");
    plaintext.value = r.plaintext;
    showPlain.value = true;
    await load();
  } catch (e) {
    message.error("重置失败：" + errText(e));
  }
}

async function toggle(k: Key): Promise<void> {
  try {
    await patch("/keys/" + k.id, { enabled: !k.enabled });
    await load();
  } catch (e) {
    message.error("切换失败：" + errText(e));
  }
}

async function remove(k: Key): Promise<void> {
  try {
    await del("/keys/" + k.id);
    message.success("已删除");
    await load();
  } catch (e) {
    message.error("删除失败：" + errText(e));
  }
}

async function copy(t: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(t);
    message.success("已复制");
  } catch {
    message.warning("复制失败，请手动选中");
  }
}

const columns: DataTableColumns<Key> = [
  { title: "名称", key: "name", minWidth: 130 },
  {
    title: "密钥前缀", key: "keyPrefix", minWidth: 210,
    render: (k) => h("span", { class: "cg-mono" }, k.keyPrefix)
  },
  {
    title: "指纹", key: "fingerprintMode", width: 130,
    render: (k) => h(NTag, { size: "small", type: k.fingerprintMode === "passthrough" ? "default" : "info" },
      { default: () => (k.fingerprintMode === "passthrough" ? "透传" : "Claude Code") })
  },
  {
    title: "今日", key: "usageToday", width: 140,
    render: (k) => h(NText, { depth: 3, style: "font-size:12px" },
      { default: () => k.usageToday.requests + " 次 / " + k.usageToday.tokens + " tok" })
  },
  {
    title: "配额", key: "quota", width: 170,
    render: (k) => h(NText, { depth: 3, style: "font-size:12px" }, {
      default: () => {
        if (!k.quotaEnabled) return "不限";
        const parts: string[] = [];
        if (k.rateLimitPerMin) parts.push(k.rateLimitPerMin + "/分");
        if (k.dailyRequestLimit) parts.push(k.dailyRequestLimit + " 次/天");
        if (k.dailyTokenLimit) parts.push(k.dailyTokenLimit + " tok/天");
        return parts.length ? parts.join(" · ") : "不限";
      }
    })
  },
  {
    title: "启用", key: "enabled", width: 80,
    render: (k) => h(NSwitch, { value: k.enabled, size: "small", onUpdateValue: () => void toggle(k) })
  },
  {
    title: "操作", key: "act", width: 210, align: "right",
    render: (k) => h(NSpace, { justify: "end", size: "small" }, {
      default: () => [
        h(NButton, { size: "tiny", onClick: () => openEdit(k) }, { default: () => "编辑" }),
        h(NPopconfirm, { onPositiveClick: () => void resetSecret(k) }, {
          trigger: () => h(NButton, { size: "tiny" }, { default: () => "重置密钥" }),
          default: () => "重置后旧密钥立即失效，确定？"
        }),
        h(NPopconfirm, { onPositiveClick: () => void remove(k) }, {
          trigger: () => h(NButton, { size: "tiny", type: "error" }, { default: () => "删除" }),
          default: () => "删除后不可恢复，确定？"
        })
      ]
    })
  }
];

onMounted(load);
</script>

<template>
  <div class="cg-page-head">
    <span class="cg-page-head__title">API Key</span>
    <span class="cg-page-head__sub">对外签发的接入密钥</span>
  </div>

  <n-card size="small">
    <template #header>
      <n-space align="center">
        <span>密钥（{{ rows.length }} 个）</span>
        <n-button size="small" type="primary" @click="openCreate">新建</n-button>
        <n-button size="small" quaternary @click="load">刷新</n-button>
      </n-space>
    </template>
    <n-data-table :columns="columns" :data="rows" :loading="loading" :bordered="false" size="small" />
  </n-card>

  <n-modal v-model:show="showEdit" preset="card" style="width: 520px;" :title="editing ? '编辑 Key' : '新建 Key'">
    <n-form label-placement="left" label-width="96">
      <n-form-item label="名称"><n-input v-model:value="form.name" placeholder="例如 Claude Code" /></n-form-item>
      <n-form-item label="指纹模式">
        <n-select v-model:value="form.fingerprintMode" :options="[
          { label: 'Claude Code（网关补全指纹头）', value: 'claude_code' },
          { label: '透传（原样转发客户端头）', value: 'passthrough' }
        ]" />
      </n-form-item>
      <n-form-item label="限流（每分钟）"><n-input-number v-model:value="form.rateLimitPerMin" :min="0" /></n-form-item>
      <n-form-item label="每日请求"><n-input-number v-model:value="form.dailyRequestLimit" :min="0" /></n-form-item>
      <n-form-item label="每日 token"><n-input-number v-model:value="form.dailyTokenLimit" :min="0" /></n-form-item>
      <n-form-item label="启用配额"><n-checkbox v-model:checked="form.quotaEnabled" /></n-form-item>
      <n-form-item label="允许模型"><n-input v-model:value="form.allowedModels" placeholder="留空不限，逗号分隔" /></n-form-item>
      <n-form-item label="允许协议"><n-input v-model:value="form.allowedProtocols" placeholder="留空不限，例如 anthropic,openai" /></n-form-item>
    </n-form>
    <template #footer>
      <n-space justify="end">
        <n-button @click="showEdit = false">取消</n-button>
        <n-button type="primary" @click="save">保存</n-button>
      </n-space>
    </template>
  </n-modal>

  <n-modal v-model:show="showPlain" preset="card" style="width: 560px;" title="新密钥（只显示这一次）">
    <n-alert type="warning" :bordered="false" style="margin-bottom: 12px;">
      这段明文只在这里出现一次，关掉就再也拿不到了。现在复制走。
    </n-alert>
    <n-input :value="plaintext" readonly type="textarea" :autosize="{ minRows: 2, maxRows: 4 }" />
    <template #footer>
      <n-space justify="end">
        <n-button @click="copy(plaintext)">复制</n-button>
        <n-button type="primary" @click="showPlain = false">我已保存</n-button>
      </n-space>
    </template>
  </n-modal>
</template>
