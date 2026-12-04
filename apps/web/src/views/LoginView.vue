<script setup lang="ts">
import { onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useI18n } from "vue-i18n";
import { NButton, NInput, NTag } from "naive-ui";

import claudeIcon from "../assets/claude.svg";
import { errorText } from "../i18n/api";
import { backendVersion, ensureSession, login } from "../api/session";
import { toast } from "../ui";

/**
 * 登录页。
 *
 * 就一件事：把密钥换成一张 12 小时的票据。页面上不放任何说明文档式的长文本 ——
 * 用户到这里只有一个动作，多余的句子只会让人多读两行。
 */
const { t } = useI18n();
const route = useRoute();
const router = useRouter();

const key = ref("");
const busy = ref(false);
const failed = ref("");

function next(): string {
  return typeof route.query.next === "string" ? route.query.next : "";
}

async function submit(): Promise<void> {
  const v = key.value.trim();
  if (!v) {
    failed.value = t("login.required");
    return;
  }
  busy.value = true;
  failed.value = "";
  try {
    await login(v);
    key.value = "";
    toast.success(t("login.welcome"));
    void router.replace(next() || "/overview");
  } catch (e) {
    failed.value = errorText(e);
  } finally {
    busy.value = false;
  }
}

onMounted(async () => {
  /* 票据还有效就直接进去 */
  if (await ensureSession(true)) void router.replace(next() || "/overview");
});
</script>

<template>
  <div class="login">
    <div class="login-card">
      <div class="login-brand">
        <img :src="claudeIcon" alt="Claude" />
        <div>
          <div class="login-name">ClaudeGate</div>
          <div class="faint" style="font-size: 11.5px;">{{ t("app.tagline") }}</div>
        </div>
        <div class="spacer" />
        <n-tag v-if="backendVersion" size="tiny" :bordered="false" class="mono">v{{ backendVersion }}</n-tag>
      </div>

      <n-input
        v-model:value="key"
        type="password"
        show-password-on="click"
        size="large"
        :status="failed ? 'error' : undefined"
        :placeholder="t('login.placeholder')"
        :disabled="busy"
        @keyup.enter="submit"
      />

      <div v-if="failed" class="login-err">{{ failed }}</div>

      <n-button type="primary" size="large" block :loading="busy" @click="submit">
        {{ t("login.submit") }}
      </n-button>

      <div class="faint" style="font-size: 11.5px; text-align: center;">
        {{ t("login.hint") }}
      </div>
    </div>
  </div>
</template>

<style scoped>
.login {
  min-height: 100vh;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background:
    radial-gradient(1100px 520px at 50% -10%, rgba(91, 140, 255, 0.13), transparent 62%),
    var(--cg-bg);
}
.login-card {
  width: 380px;
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 26px 24px;
  border-radius: 14px;
  border: 1px solid var(--cg-line);
  background: var(--cg-surface);
  box-shadow: 0 18px 50px rgba(0, 0, 0, 0.5);
}
.login-brand {
  display: flex;
  align-items: center;
  gap: 11px;
  margin-bottom: 2px;
}
.login-brand img {
  width: 32px;
  height: 32px;
}
.login-name {
  font-size: 16.5px;
  font-weight: 600;
  letter-spacing: 0.3px;
  line-height: 1.25;
}
.login-err {
  color: var(--cg-danger);
  font-size: 12.5px;
  margin-top: -6px;
}
</style>
