<script setup lang="ts">
import { onMounted, ref } from "vue";
import {
  NCard, NGrid, NGi, NForm, NFormItem, NSelect, NSwitch, NInputNumber, NButton,
  NSpace, NAlert, NModal, NInput, NText, NTag, NSpin, NPopconfirm, useMessage
} from "naive-ui";
import { get, post, errText } from "../api/client";

interface Settings {
  guardMode: string; stegoMode: string; reqIdInResponse: string;
  injectMissing: boolean; logRetentionDays: number; runtimeLogMax: number;
}
interface KeyInfo { keyFile: string; envFile: string; envMirrored: boolean; masterFingerprint: string }
interface ModelsStatus {
  source?: string; fetchedAt?: number | null; count?: number; error?: string | null;
  models?: Array<{ id: string; disabled?: boolean }>;
}

const message = useMessage();
const form = ref<Settings>({
  guardMode: "strict", stegoMode: "block", reqIdInResponse: "error",
  injectMissing: false, logRetentionDays: 14, runtimeLogMax: 20000
});
const keyInfo = ref<KeyInfo | null>(null);
const models = ref<ModelsStatus | null>(null);
const loading = ref(true);
const saving = ref(false);
const newKey = ref("");
const showNewKey = ref(false);

async function load(): Promise<void> {
  loading.value = true;
  try {
    form.value = await get<Settings>("/settings");
    keyInfo.value = await get<KeyInfo>("/admin/key");
    models.value = await get<ModelsStatus>("/models");
  } catch (e) {
    message.error("读取设置失败：" + errText(e));
  } finally {
    loading.value = false;
  }
}

async function save(): Promise<void> {
  saving.value = true;
  try {
    await post("/settings", form.value);
    message.success("已保存（部分项需要重启容器才生效）");
  } catch (e) {
    message.error("保存失败：" + errText(e));
  } finally {
    saving.value = false;
  }
}

async function resetAdminKey(): Promise<void> {
  try {
    /* core 的 admin.keyreset 回 { key, info } —— 字段名是 key 不是 plaintext */
    const r = await post<{ key: string }>("/admin/key/reset");
    newKey.value = r.key;
    showNewKey.value = true;
    await load();
  } catch (e) {
    message.error("重置失败：" + errText(e));
  }
}

async function refreshModels(): Promise<void> {
  try {
    await post("/models/refresh");
    message.success("已触发刷新");
    await load();
  } catch (e) {
    message.error("刷新失败：" + errText(e));
  }
}

onMounted(load);
</script>

<template>
  <div class="cg-page-head">
    <span class="cg-page-head__title">设置</span>
    <span class="cg-page-head__sub">守卫、隐写、日志与出站</span>
  </div>

  <n-spin :show="loading">
    <n-grid :cols="2" :x-gap="12" :y-gap="12" responsive="screen" item-responsive>
      <n-gi>
        <n-card title="守卫与隐写" size="small">
          <n-form label-placement="left" label-width="110">
            <n-form-item label="守卫模式">
              <n-select v-model:value="form.guardMode" :options="[
                { label: 'strict（严格）', value: 'strict' },
                { label: 'lenient（宽松）', value: 'lenient' },
                { label: 'off（关闭）', value: 'off' }
              ]" />
            </n-form-item>
            <n-form-item label="隐写检测">
              <n-select v-model:value="form.stegoMode" :options="[
                { label: 'block（拦截）', value: 'block' },
                { label: 'strip（剥掉）', value: 'strip' },
                { label: 'log（只记日志）', value: 'log' },
                { label: 'off（关闭）', value: 'off' }
              ]" />
            </n-form-item>
            <n-form-item label="请求 ID 回传">
              <n-select v-model:value="form.reqIdInResponse" :options="[
                { label: 'error（仅错误响应）', value: 'error' },
                { label: 'always（总是）', value: 'always' },
                { label: 'off（不回传）', value: 'off' }
              ]" />
            </n-form-item>
            <n-form-item label="补缺失指纹头">
              <n-switch v-model:value="form.injectMissing" />
            </n-form-item>
          </n-form>
        </n-card>
      </n-gi>

      <n-gi>
        <n-card title="日志" size="small">
          <n-form label-placement="left" label-width="110">
            <n-form-item label="保留天数">
              <n-input-number v-model:value="form.logRetentionDays" :min="1" :max="3650" />
            </n-form-item>
            <n-form-item label="运行日志上限">
              <n-input-number v-model:value="form.runtimeLogMax" :min="100" :max="1000000" />
            </n-form-item>
          </n-form>
          <n-alert type="info" :bordered="false" style="font-size: 12px;">
            这两项在下次清理时才生效（清理定时器每轮跑一次）。
          </n-alert>
        </n-card>
      </n-gi>

      <n-gi>
        <n-card title="管理员密钥" size="small">
          <n-space vertical size="small">
            <n-text depth="3" style="font-size: 12px;">主密钥文件：{{ keyInfo?.keyFile }}</n-text>
            <n-text depth="3" style="font-size: 12px;">指纹：{{ keyInfo?.masterFingerprint }}</n-text>
            <n-text v-if="keyInfo?.envMirrored" depth="3" style="font-size: 12px;">
              已镜像到 {{ keyInfo?.envFile }} 的 ADMIN_SECRET
            </n-text>
            <n-popconfirm @positive-click="resetAdminKey">
              <template #trigger>
                <n-button size="small" type="warning">重置登录密钥</n-button>
              </template>
              重置后当前会话立刻失效，新密钥只显示一次。确定？
            </n-popconfirm>
          </n-space>
        </n-card>
      </n-gi>

      <n-gi>
        <n-card title="模型目录" size="small">
          <n-space vertical size="small">
            <n-space size="small" align="center">
              <n-tag size="small" type="info">{{ models?.source || "未知来源" }}</n-tag>
              <n-tag size="small">{{ models?.count ?? 0 }} 个</n-tag>
            </n-space>
            <n-text v-if="models?.error" type="error" style="font-size: 12px;">{{ models.error }}</n-text>
            <n-button size="small" @click="refreshModels">从上游刷新</n-button>
          </n-space>
        </n-card>
      </n-gi>
    </n-grid>

    <div style="margin-top: 16px;">
      <n-button type="primary" :loading="saving" @click="save">保存设置</n-button>
    </div>
  </n-spin>

  <n-modal v-model:show="showNewKey" preset="card" style="width: 560px;" title="新的登录密钥（只显示这一次）">
    <n-alert type="warning" :bordered="false" style="margin-bottom: 12px;">
      立刻保存。关闭后无从找回，只能再重置一次。
    </n-alert>
    <n-input :value="newKey" readonly />
  </n-modal>
</template>
