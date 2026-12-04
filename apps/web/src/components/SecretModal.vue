<script setup lang="ts">
import { NAlert, NButton, NModal } from "naive-ui";
import { useI18n } from "vue-i18n";

import CopyField from "./CopyField.vue";

/**
 * 「明文只显示这一次」的弹窗。新建 Key、重置 Key、重置登录密钥三处共用。
 */
defineProps<{ show: boolean; title: string; hint: string; value: string }>();
const emit = defineEmits<{ (e: "update:show", v: boolean): void }>();
const { t } = useI18n();
</script>

<template>
  <n-modal
    :show="show"
    preset="card"
    style="width: 560px;"
    :title="title"
    @update:show="(v: boolean) => emit('update:show', v)"
  >
    <n-alert type="warning" :bordered="false" style="margin-bottom: 12px;">{{ hint }}</n-alert>
    <copy-field :value="value" textarea />
    <template #footer>
      <div style="display: flex; justify-content: flex-end;">
        <n-button type="primary" @click="emit('update:show', false)">{{ t('common.close') }}</n-button>
      </div>
    </template>
  </n-modal>
</template>
