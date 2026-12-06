<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import {
  NAlert, NButton, NCard, NDataTable, NDropdown, NForm,
  NFormItem, NInput, NModal, NRadioButton, NRadioGroup, NSpace, NSpin, NTabPane, NTabs, NTag
} from "naive-ui";

import CopyField from "@/components/CopyField.vue";
import { useAction, useAsync } from "@/composables/useAsync";
import { useNow } from "@/composables/useNow";
import { fmtTime, leftText, remainingText } from "@/utils/format";
import { lines, tip } from "@/utils/tooltip";
import { usageLabel, usagePct } from "@/utils/usage";
import { get, post, patch, del } from "@/api/client";
import { extractOAuth } from "../logic";

const emit = defineEmits<{ done: [] }>();
const { t } = useI18n();
const { isBusy, exec } = useAction();

const show = defineModel<boolean>("show", { default: false });

const add = ref({ tab: "oauth", label: "", secret: "", state: "", url: "", code: "" });

watch(show, (on) => {
  if (on) add.value = { tab: "oauth", label: "", secret: "", state: "", url: "", code: "" };
});

/**
 * 从粘贴的内容里取 code / state —— 纯正则抠参数，不解析 URL。
 *
 * 用户粘的可能是整条回调地址、只带查询串的片段，也可能就是 code 本身。
 * 正则对这三种一视同仁：有 code= 就取它后面的值，没有就把整段当 code。
 * 不用 new URL() 是因为它要求输入是合法绝对地址，用户少粘一个 http:// 就白屏。
 */

/* 粘进来的东西解析出了什么，用来在界面上给个即时反馈 */
const addPicked = computed(() => extractOAuth(add.value.code));
async function startOAuth(): Promise<void> {
  const r = await exec("oauth-start", () => post<{ state: string; authorizeUrl: string }>("/oauth/start"));
  if (!r.ok || !r.value) return;
  add.value.state = r.value.state;
  add.value.url = r.value.authorizeUrl;
}

async function finishOAuth(): Promise<void> {
  const picked = extractOAuth(add.value.code);
  const code = picked.code;
  const state = picked.state || add.value.state;
  if (!code || !state) return;
  const r = await exec("oauth-finish", () =>
    post("/oauth/finish", { state, code }), { success: "accounts.added" });
  if (r.ok) {
    show.value = false;
    emit("done");
  }
}

async function addBySecret(): Promise<void> {
  const secret = add.value.secret.trim();
  if (!secret) return;
  const r = await exec("add", () => post("/accounts", {
    kind: add.value.tab === "refresh" ? "oauth" : "apikey",
    secret,
    label: add.value.label.trim()
  }), { success: "accounts.added" });
  if (r.ok) {
    show.value = false;
    emit("done");
  }
}


</script>

<template>
<n-modal v-model:show="show" preset="card" :title="t('accounts.addTitle')" style="width: 540px" :bordered="false">
      <n-alert type="info" :bordered="false" style="margin-bottom: 14px;">{{ t("accounts.addHint") }}</n-alert>
      <n-tabs v-model:value="add.tab" type="line" animated>
        <n-tab-pane name="oauth" :tab="t('accounts.tabOAuth')">
          <div class="stack">
            <n-alert type="info" :bordered="false">{{ t("accounts.oauthHint") }}</n-alert>
            <n-button type="primary" :loading="isBusy('oauth-start')" @click="startOAuth">
              {{ t("accounts.startAuth") }}
            </n-button>

            <template v-if="add.url">
              <div class="field-label">{{ t("accounts.oauthUrlHint") }}</div>
              <copy-field :value="add.url" />
              <n-input
                v-model:value="add.code"
                type="textarea"
                :autosize="{ minRows: 2, maxRows: 4 }"
                :placeholder="t('accounts.callbackPlaceholder')"
              />
              <!-- 粘完立刻告诉用户抓到了什么，省得点了提交才发现粘错 -->
              <n-space v-if="addPicked.code" :size="6">
                <n-tag size="small" :bordered="false" type="success">
                  code {{ addPicked.code.slice(0, 8) }}…
                </n-tag>
                <n-tag size="small" :bordered="false" :type="addPicked.state || add.state ? 'success' : 'warning'">
                  state {{ (addPicked.state || add.state).slice(0, 8) }}…
                </n-tag>
              </n-space>
              <div class="row">
                <div class="spacer" />
                <n-button
                  type="primary"
                  :loading="isBusy('oauth-finish')"
                  :disabled="!addPicked.code || !(addPicked.state || add.state)"
                  @click="finishOAuth"
                >
                  {{ t("accounts.finishAdd") }}
                </n-button>
              </div>
            </template>
          </div>
        </n-tab-pane>

        <n-tab-pane name="refresh" :tab="t('accounts.tabRefresh')">
          <div class="stack">
            <n-form label-placement="top" :show-feedback="false">
              <n-form-item :label="t('accounts.label')">
                <n-input v-model:value="add.label" :placeholder="t('accounts.labelPlaceholder')" />
              </n-form-item>
              <n-form-item :label="t('accounts.refreshToken')">
                <n-input v-model:value="add.secret" type="textarea" :autosize="{ minRows: 3, maxRows: 6 }" />
              </n-form-item>
            </n-form>
            <div class="row">
              <div class="spacer" />
              <n-button @click="show = false">{{ t("common.cancel") }}</n-button>
              <n-button type="primary" :loading="isBusy('add')" @click="addBySecret">{{ t("accounts.add") }}</n-button>
            </div>
          </div>
        </n-tab-pane>

        <n-tab-pane name="key" :tab="t('accounts.tabKey')">
          <div class="stack">
            <n-form label-placement="top" :show-feedback="false">
              <n-form-item :label="t('accounts.label')">
                <n-input v-model:value="add.label" :placeholder="t('accounts.labelPlaceholder')" />
              </n-form-item>
              <n-form-item :label="t('accounts.apiKey')">
                <n-input v-model:value="add.secret" type="textarea" :autosize="{ minRows: 3, maxRows: 6 }" />
              </n-form-item>
            </n-form>
            <div class="row">
              <div class="spacer" />
              <n-button @click="show = false">{{ t("common.cancel") }}</n-button>
              <n-button type="primary" :loading="isBusy('add')" @click="addBySecret">{{ t("accounts.add") }}</n-button>
            </div>
          </div>
        </n-tab-pane>
      </n-tabs>
    </n-modal>
</template>
