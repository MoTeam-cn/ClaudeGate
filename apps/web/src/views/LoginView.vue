<script setup lang="ts">
import { onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useI18n } from "vue-i18n";
import { NButton, NCard, NInput, NSpace, NText } from "naive-ui";

import logoUrl from "../assets/logo.svg";
import { errorText } from "../i18n/api";
import { ensureSession, login } from "../api/session";
import { useUi } from "../ui";

const { t } = useI18n();
const route = useRoute();
const router = useRouter();
const { message } = useUi();

const key = ref("");
const busy = ref(false);

function next(): string {
  return typeof route.query.next === "string" ? route.query.next : "";
}

async function submit(): Promise<void> {
  const v = key.value.trim();
  if (!v) {
    message.warning(t("login.required"));
    return;
  }
  busy.value = true;
  try {
    /* 唯一一次把密钥发出去。之后浏览器手里只有一张 12 小时的派生票据 */
    await login(v);
    key.value = "";
    void router.replace(next() || "/overview");
  } catch (e) {
    message.error(t("login.invalid") + ": " + errorText(e));
  } finally {
    busy.value = false;
  }
}

onMounted(async () => {
  /* 票据还有效就直接进去，不用再输一遍 */
  if (await ensureSession(true)) void router.replace(next() || "/overview");
});
</script>

<template>
  <div class="login-wrap">
    <div class="login-brand">
      <img :src="logoUrl" alt="ClaudeGate" style="width: 34px; height: 34px;" />
      <div>
        <div class="login-name">ClaudeGate</div>
        <div class="dim" style="font-size: 12px;">{{ t("app.tagline") }}</div>
      </div>
    </div>

    <n-card size="small" style="width: 380px;">
      <n-space vertical size="large">
        <n-text depth="3" style="font-size: 13px;">{{ t("login.hint") }}</n-text>
        <n-input
          v-model:value="key"
          type="password"
          show-password-on="click"
          :placeholder="t('login.placeholder')"
          :disabled="busy"
          @keyup.enter="submit"
        />
        <n-button type="primary" block :loading="busy" @click="submit">{{ t("login.submit") }}</n-button>
      </n-space>
    </n-card>
  </div>
</template>

<style scoped>
.login-wrap {
  min-height: 100vh;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 22px;
  padding: 24px;
}
.login-brand {
  display: flex;
  align-items: center;
  gap: 10px;
}
.login-name {
  font-size: 18px;
  font-weight: 600;
  letter-spacing: 0.4px;
}
</style>
