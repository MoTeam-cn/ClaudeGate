<script setup lang="ts">
import { computed, h, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { NAlert, NButton, NInputNumber, NSwitch, NTag } from "naive-ui";

import { get, post } from "@/api/client";
import { useAction, useAsync } from "@/composables/useAsync";
import { toast } from "@/ui";
import { fmtTime } from "@/utils/format";

/**
 * 自动备份。
 *
 * 账号与 Key 是真正不能丢的东西，所以这里必须能一眼看出：开着没、下次什么时候、
 * 已有几份、最近一次成功了没。改完立即重排定时器，不用重启。
 */
interface BackupFile {
  name: string;
  bytes: number;
  at: number;
}
interface State {
  enabled: boolean;
  hour: number;
  keep: number;
  dir: string;
  lastRunAt: number | null;
  lastFile: string | null;
  lastError: string | null;
  nextRunAt: number | null;
  files: BackupFile[];
}

const { t } = useI18n();
const { isBusy, exec } = useAction();
const { data, loading, run } = useAsync(() => get<State>("/backup"));

const hour = ref<number | null>(null);
const keep = ref<number | null>(null);

const state = computed(() => data.value);
const files = computed(() => state.value?.files ?? []);

function sync(): void {
  hour.value = state.value?.hour ?? 4;
  keep.value = state.value?.keep ?? 3;
}

async function save(patch: Record<string, unknown>): Promise<void> {
  await post("/backup/save", patch);
  await run({ silent: true });
  if (!patch.enabled) sync();
}

async function saveNumbers(): Promise<void> {
  await post("/backup/save", { hour: hour.value, keep: keep.value });
  await run({ silent: true });
  toast.success(t("settings.backupSaved"));
}

async function runNow(): Promise<void> {
  const r = await exec("backup:run", () => post<{ file: BackupFile }>("/backup/run", {}), { success: "settings.backupDone" });
  if (r.ok) await run({ silent: true });
}

function fmtSize(bytes: number): string {
  if (bytes > 1024 * 1024) return (bytes / 1024 / 1024).toFixed(1) + " MB";
  return Math.round(bytes / 1024) + " KB";
}

onMounted(async () => {
  await run();
  sync();
});
</script>

<template>
  <div>
    <div class="row" style="gap: 12px; flex-wrap: wrap; align-items: center">
      <n-switch
        :value="state?.enabled ?? false"
        size="small"
        @update:value="(v) => save({ enabled: v as boolean })"
      />
      <span style="font-size: 12.5px">{{ t("settings.backupEnabled") }}</span>

      <template v-if="state?.enabled">
        <span class="dim" style="font-size: 12.5px">{{ t("settings.backupAt") }}</span>
        <n-input-number v-model:value="hour" size="tiny" :min="0" :max="23" style="width: 76px" />
        <span class="dim" style="font-size: 12.5px">{{ t("settings.backupOClock") }}</span>
        <span class="dim" style="font-size: 12.5px">{{ t("settings.backupKeep") }}</span>
        <n-input-number v-model:value="keep" size="tiny" :min="1" :max="30" style="width: 76px" />
        <span class="dim" style="font-size: 12.5px">{{ t("settings.backupCopies") }}</span>
        <n-button size="tiny" secondary :disabled="hour === state.hour && keep === state.keep" @click="saveNumbers">
          {{ t("common.save") }}
        </n-button>
      </template>

      <n-button size="tiny" :loading="isBusy('backup:run')" @click="runNow">{{ t("settings.backupNow") }}</n-button>
    </div>

    <div class="backup-meta">
      <span v-if="state?.nextRunAt">{{ t("settings.backupNext") }} {{ fmtTime(state.nextRunAt, false) }}</span>
      <span v-else-if="state && !state.enabled" class="dim">{{ t("settings.backupOff") }}</span>
      <span v-if="state?.lastRunAt" class="dim">
        {{ t("settings.backupLast") }} {{ fmtTime(state.lastRunAt, true) }}
      </span>
      <span class="dim mono" style="font-size: 11px">{{ state?.dir }}</span>
    </div>

    <n-alert v-if="state?.lastError" type="error" :bordered="false" style="margin-top: 8px; font-size: 12px">
      {{ state.lastError }}
    </n-alert>

    <div v-if="files.length" class="backup-files">
      <div v-for="f in files" :key="f.name" class="backup-file">
        <span class="mono" style="font-size: 11.5px">{{ f.name }}</span>
        <span class="dim" style="font-size: 11.5px">{{ fmtSize(f.bytes) }} · {{ fmtTime(f.at, false) }}</span>
        <n-tag v-if="f.name === state?.lastFile" size="tiny" :bordered="false" type="success">
          {{ t("settings.backupLatest") }}
        </n-tag>
      </div>
    </div>
    <div v-else-if="!loading" class="dim" style="font-size: 12px; margin-top: 8px">
      {{ t("settings.backupNone") }}
    </div>
  </div>
</template>
