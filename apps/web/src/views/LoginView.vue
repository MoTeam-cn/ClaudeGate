<script setup lang="ts">
import { ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useI18n } from "vue-i18n";
import { NButton, NCard, NInput, NSpace, NText, useMessage } from "naive-ui";

import { http, setToken, errText } from "../api/client";

const { t } = useI18n();
const route = useRoute();
const router = useRouter();
const message = useMessage();

const key = ref("");
const busy = ref(false);

async function submit(): Promise<void> {
  const v = key.value.trim();
  if (!v) {
    message.warning(t("login.required"));
    return;
  }
  busy.value = true;
  try {
    /* 先拿一次真请求验，错的密钥不写进 localStorage */
    await http.get("/session", { headers: { "x-admin-token": v } });
    setToken(v);
    const next = typeof route.query.next === "string" ? route.query.next : "";
    void router.replace(next || { name: "overview" });
  } catch (e) {
    message.error(t("login.invalid") + "：" + errText(e));
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div class="cg-login">
    <n-card style="width: 380px;" :title="t('login.title')">
      <n-space vertical size="large">
        <n-text depth="3" style="font-size: 13px;">{{ t('login.hint') }}</n-text>
        <n-input
          v-model:value="key"
          type="password"
          show-password-on="click"
          :placeholder="t('login.placeholder')"
          :disabled="busy"
          @keyup.enter="submit"
        />
        <n-button type="primary" block :loading="busy" @click="submit">{{ t('login.submit') }}</n-button>
      </n-space>
    </n-card>
  </div>
</template>
