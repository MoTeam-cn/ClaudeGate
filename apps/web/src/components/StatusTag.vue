<script setup lang="ts">
import { computed } from "vue";
import { NTag } from "naive-ui";
import { useI18n } from "vue-i18n";

/**
 * 账号状态标签。状态值 → 颜色 + 文案的映射只在这里写一份。
 */
const props = defineProps<{ status: string; countdown?: string }>();

const TYPE: Record<string, "success" | "warning" | "error" | "default"> = {
  active: "success",
  cooling: "warning",
  exhausted: "error",
  error: "error",
  suspended: "warning",
  disabled: "default"
};

const LABEL_KEY: Record<string, string> = {
  active: "accounts.statusActive",
  cooling: "accounts.statusCooling",
  exhausted: "accounts.statusExhausted",
  error: "accounts.statusError",
  suspended: "accounts.statusSuspended",
  disabled: "accounts.statusDisabled"
};

const { t } = useI18n();
const type = computed(() => TYPE[props.status] ?? "default");
const label = computed(() => {
  const key = LABEL_KEY[props.status];
  const base = key ? t(key) : props.status;
  return props.countdown ? base + " " + props.countdown : base;
});
</script>

<template>
  <n-tag size="small" :type="type">{{ label }}</n-tag>
</template>
