<script setup lang="ts">
import { onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useI18n } from "vue-i18n";
import { NButton, NCard, NInput, NSpace, NText, useMessage } from "naive-ui";

import { errText } from "../api/client";
import { ensureSession, login } from "../api/session";

const { t } = useI18n();
const route = useRoute();
const router = useRouter();
const message = useMessage();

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
    /* 唯一一次把密钥发出去。之后浏览器手里只剩一个 HttpOnly Cookie，JS 读不到 */
    await login(v);
    key.value = "";
    void router.replace(next() || "/");
  } catch (e) {
    message.error(t("login.invalid") + ": " + errText(e));
  } finally {
    busy.value = false;
  }
}

onMounted(async () => {
  /* 票据还有效就直接进去，不用再输一遍 */
  if (await ensureSession(true)) void router.replace(next() || "/");
});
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
