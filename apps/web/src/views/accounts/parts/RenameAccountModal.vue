<script setup lang="ts">
import { NButton, NInput, NModal } from "naive-ui";
import { useI18n } from "vue-i18n";

import { useAction } from "@/composables/useAsync";
import { patch } from "@/api/client";

/**
 * 「改备注名」弹窗。状态自己持有（show + id + value），父组件只传 account 与刷新回调 ——
 * 弹窗内部的事不外泄，父组件不用 care 是在打字还是在提交。
 */
const props = defineProps<{ account: { id: string; label: string } | null }>();
const emit = defineEmits<{ done: [] }>();

const { t } = useI18n();
const { isBusy, exec } = useAction();

const show = defineModel<boolean>("show", { default: false });
const value = defineModel<string>("value", { default: "" });

async function submit(): Promise<void> {
  if (!props.account) return;
  const r = await exec("rename:" + props.account.id, () =>
    patch("/accounts/" + props.account!.id, { label: value.value.trim() }), { success: "common.saved" });
  if (r.ok) {
    show.value = false;
    emit("done");
  }
}
</script>

<template>
  <n-modal v-model:show="show" preset="card" :title="t('accounts.renameTitle')" style="width: 440px" :bordered="false">
    <n-input v-model:value="value" :placeholder="t('accounts.renamePlaceholder')" @keyup.enter="submit" />
    <div class="row" style="margin-top: 14px;">
      <div class="spacer" />
      <n-button @click="show = false">{{ t("common.cancel") }}</n-button>
      <n-button type="primary" :loading="isBusy('rename:' + account?.id)" @click="submit">
        {{ t("common.save") }}
      </n-button>
    </div>
  </n-modal>
</template>
