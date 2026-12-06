<script setup lang="ts">
import { NButton, NInput, NSpace } from "naive-ui";
import { useI18n } from "vue-i18n";

import { toast } from "@/ui";
import { copyText } from "@/utils/clipboard";

/**
 * 只读 + 一键复制。密钥、导出地址、授权链接都用它。
 * 复制失败要说人话（非 https 下 clipboard 会抛），所以统一在这里兜底。
 */
const props = defineProps<{ value: string; textarea?: boolean }>();
const { t } = useI18n();

async function copy(): Promise<void> {
  const ok = await copyText(props.value);
  if (ok) toast.success(t("common.copied"));
  else toast.warning(t("common.copyFailed"));
}
</script>

<template>
  <n-space vertical size="small" style="width: 100%;">
    <n-input
      :value="value"
      readonly
      :type="textarea ? 'textarea' : 'text'"
      :autosize="textarea ? { minRows: 2, maxRows: 4 } : undefined"
    />
    <n-button size="small" @click="copy">{{ t('common.copy') }}</n-button>
  </n-space>
</template>
