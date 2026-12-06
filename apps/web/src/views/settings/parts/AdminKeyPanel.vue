<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { NButton, NDescriptions, NDescriptionsItem, NSpace, NTag } from "naive-ui";
import SecretModal from "@/components/SecretModal.vue";
import { dialogBox } from "@/ui";
import { useAction, useAsync } from "@/composables/useAsync";
import { get, post } from "@/api/client";

const props = defineProps<{ keyInfo: { keyFile: string; envFile: string; envMirrored: boolean; masterFingerprint?: string | null } | null }>();
const emit = defineEmits<{ done: [] }>();
const { t } = useI18n();
const { isBusy, exec } = useAction();
const dialog = dialogBox.api;

const newKey = ref({ show: false, value: "" });

function resetAdminKey(): void {
  dialog.warning({
    title: t("settings.resetKey"),
    content: t("settings.resetKeyConfirm"),
    positiveText: t("common.confirm"),
    negativeText: t("common.cancel"),
    onPositiveClick: async () => {
      const r = await exec("resetKey", () => post<{ key: string }>("/admin/key/reset"));
      if (r.ok && r.value) {
        newKey.value = { show: true, value: r.value.key };
        emit("done");
      }
    }
  });
}
</script>

<template>
<!-- 管理员密钥 -->
        <n-collapse-item :title="t('settings.adminKeyTitle')" name="key">
          <template #header-extra>
            <n-tag size="tiny" :bordered="false">{{ t("settings.hotReadonly") }}</n-tag>
              <secret-modal
      v-model:show="newKey.show"
      :title="t('settings.newKeyTitle')"
      :hint="t('settings.newKeyHint')"
      :value="newKey.value"
    />
</template>
          <n-space vertical :size="12">
            <n-descriptions v-if="keyInfo" :column="1" label-placement="left" size="small" bordered>
              <n-descriptions-item :label="t('settings.keyFile')">
                <span class="mono">{{ keyInfo.keyFile }}</span>
              </n-descriptions-item>
              <n-descriptions-item :label="t('settings.fingerprint')">
                <span class="mono dim">{{ keyInfo.masterFingerprint || "—" }}</span>
              </n-descriptions-item>
              <n-descriptions-item :label="t('settings.envMirrored')">
                <n-tag size="small" :bordered="false" :type="keyInfo.envMirrored ? 'success' : 'default'">
                  {{ keyInfo.envMirrored ? t("common.enabled") : t("common.disabled") }}
                </n-tag>
              </n-descriptions-item>
            </n-descriptions>
            <div class="row">
              <n-button size="small" type="warning" :loading="isBusy('resetKey')" @click="resetAdminKey">
                {{ t("settings.resetKey") }}
              </n-button>
              <span class="dim" style="font-size: 12px">{{ t("settings.resetKeyHint") }}</span>
            </div>
          </n-space>
        </n-collapse-item>
</template>
