<script setup lang="ts">
import { ref } from "vue";
import { useI18n } from "vue-i18n";
import {
  NAlert, NButton, NCard, NInput, NModal, NSpace, NSpin, NTag
} from "naive-ui";

import CopyField from "@/components/CopyField.vue";
import { useAction } from "@/composables/useAsync";
import { post } from "@/api/client";
import type { Account } from "../types";
import { computed } from "vue";
import { extractOAuth } from "../logic";

/** 「重新授权」弹窗：针对某个已有 OAuth 号再走一遍授权。 */
const emit = defineEmits<{ done: [] }>();
const { t } = useI18n();
const { isBusy, exec } = useAction();

const show = defineModel<boolean>("show", { default: false });
const props = defineProps<{ account: { id: string; label: string } | null }>();

const relogin = ref({ target: null as Account | null, state: "", url: "", code: "" });


const reloginPicked = computed(() => extractOAuth(relogin.value.code));





async function open(a: Account): Promise<void> {
  relogin.value = { target: a, state: "", url: "", code: "" };
  const r = await exec("relogin-start:" + a.id, () =>
    post<{ state: string; authorizeUrl: string }>("/oauth/relogin/start", { id: a.id }));
  if (!r.ok || !r.value) {
    show.value = false;
    return;
  }
  relogin.value.state = r.value.state;
  relogin.value.url = r.value.authorizeUrl;
}


async function finishRelogin(): Promise<void> {
  const picked = extractOAuth(relogin.value.code);
  const code = picked.code;
  const state = picked.state || relogin.value.state;
  if (!code || !state) return;
  const r = await exec("relogin-finish", () =>
    post("/oauth/relogin/finish", { state, code }),
    { success: "accounts.relogined" });
  if (r.ok) {
    show.value = false;
    emit("done");
  }
}

</script>

<template>
<n-modal v-model:show="show" preset="card" :title="t('accounts.reloginTitle')" style="width: 540px" :bordered="false">
      <n-spin :show="isBusy('relogin-start:' + (relogin.target?.id ?? ''))">
        <n-space vertical :size="12">
          <n-alert type="info" :bordered="false">{{ t("accounts.reloginHint") }}</n-alert>
          <template v-if="relogin.url">
            <div class="field-label">{{ t("accounts.oauthUrlHint") }}</div>
            <copy-field :value="relogin.url" />
            <n-input
              v-model:value="relogin.code"
              type="textarea"
              :autosize="{ minRows: 2, maxRows: 4 }"
              :placeholder="t('accounts.callbackPlaceholder')"
            />
            <n-space v-if="reloginPicked.code" :size="6">
              <n-tag size="small" :bordered="false" type="success">code {{ reloginPicked.code.slice(0, 8) }}…</n-tag>
              <n-tag size="small" :bordered="false" :type="reloginPicked.state || relogin.state ? 'success' : 'warning'">
                state {{ (reloginPicked.state || relogin.state).slice(0, 8) }}…
              </n-tag>
            </n-space>
          </template>
          <div class="row">
            <div class="spacer" />
            <n-button @click="show = false">{{ t("common.cancel") }}</n-button>
            <n-button
              type="primary"
              :loading="isBusy('relogin-finish')"
              :disabled="!reloginPicked.code || !(reloginPicked.state || relogin.state)"
              @click="finishRelogin"
            >
              {{ t("accounts.finishRelogin") }}
            </n-button>
          </div>
        </n-space>
      </n-spin>
    </n-modal>
</template>
