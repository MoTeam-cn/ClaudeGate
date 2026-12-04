<script setup lang="ts">
import { ref } from "vue";
import { useRouter } from "vue-router";
import { NCard, NInput, NButton, NSpace, NText, useMessage } from "naive-ui";
import { http, setToken, errText } from "../api/client";

const router = useRouter();
const message = useMessage();
const key = ref("");
const busy = ref(false);

async function submit(): Promise<void> {
  const t = key.value.trim();
  if (!t) {
    message.warning("请输入登录密钥");
    return;
  }
  busy.value = true;
  try {
    /* 先拿一次真请求验，错的密钥不写进 localStorage */
    await http.get("/session", { headers: { "x-admin-token": t } });
    setToken(t);
    void router.replace({ name: "overview" });
  } catch (e) {
    message.error("密钥无效：" + errText(e));
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div style="height: 100%; display: flex; align-items: center; justify-content: center;">
    <n-card style="width: 380px;" title="ClaudeGate">
      <n-space vertical size="large">
        <n-text depth="3" style="font-size: 13px;">
          请输入面板登录密钥（首次启动时打印在容器日志里）。
        </n-text>
        <n-input
          v-model:value="key"
          type="password"
          show-password-on="click"
          placeholder="登录密钥"
          :disabled="busy"
          @keyup.enter="submit"
        />
        <n-button type="primary" block :loading="busy" @click="submit">进入</n-button>
      </n-space>
    </n-card>
  </div>
</template>
