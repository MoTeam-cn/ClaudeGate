<script setup lang="ts">
import { ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { NAlert, NButton, NInput, NModal, NRadioButton, NRadioGroup, NSpace } from "naive-ui";

import { useAction, useAsync } from "@/composables/useAsync";
import { post } from "@/api/client";

interface BatchResult { created: number; failed: number; errors: string[] }

/** 「批量导入」弹窗：状态与提交都在这里，父组件只接 done。 */
const emit = defineEmits<{ done: [] }>();
const { t } = useI18n();
const { isBusy, exec } = useAction();

const show = defineModel<boolean>("show", { default: false });

const batch = ref({ kind: "apikey" as "apikey" | "oauth", lines: "", result: null as BatchResult | null });


watch(show, (on) => {
  if (on) batch.value = { kind: "apikey", lines: "", result: null };
});


async function submitBatch(): Promise<void> {
  const r = await exec("batch", () =>
    post<BatchResult>("/accounts/batch", { kind: batch.value.kind, lines: batch.value.lines }));
  if (!r.ok || !r.value) return;
  batch.value.result = r.value;
  emit("done");
}

</script>

<template>
<n-modal v-model:show="show" preset="card" :title="t('accounts.batchImport')" style="width: 560px" :bordered="false">
      <n-space vertical :size="12">
        <n-alert type="info" :bordered="false">{{ t("accounts.batchHint") }}</n-alert>
        <n-radio-group v-model:value="batch.kind" size="small">
          <n-space>
            <n-radio-button value="apikey">{{ t("accounts.kindKey") }}</n-radio-button>
            <n-radio-button value="oauth">{{ t("accounts.kindOauth") }}</n-radio-button>
          </n-space>
        </n-radio-group>
        <n-input
          v-model:value="batch.lines"
          type="textarea"
          :autosize="{ minRows: 6, maxRows: 14 }"
          :placeholder="t('accounts.batchPlaceholder')"
        />
        <n-alert v-if="batch.result" :type="batch.result.failed ? 'warning' : 'success'" :bordered="false">
          {{ t("accounts.batchResult", { ok: batch.result.created, bad: batch.result.failed }) }}
          <div v-for="(e, i) in batch.result.errors" :key="i" class="mono" style="margin-top: 4px;">{{ e }}</div>
        </n-alert>
        <div class="row">
          <div class="spacer" />
          <n-button @click="show = false">{{ t("common.close") }}</n-button>
          <n-button type="primary" :loading="isBusy('batch')" :disabled="!batch.lines.trim()" @click="submitBatch">
            {{ t("accounts.batchStart") }}
          </n-button>
        </div>
      </n-space>
    </n-modal>
</template>
