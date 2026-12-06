<script setup lang="ts">
/** tag 可能带 v/vv 前缀（历史缓存/GitHub 返回），统一剥干净再显示 */
function stripV(v: string | null | undefined): string {
  return (v ?? "").replace(/^v+/i, "");
}
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { NButton, NSpace, NTag } from "naive-ui";

import UpdateNotesModal from "@/components/UpdateNotesModal.vue";
import { useUpdateCheck } from "@/composables/useUpdateCheck";
import { backendVersion } from "@/api/session";
import { fmtTime } from "@/utils/format";

/* 「关于 / 更新检查」：版本信息、更新校验、更新说明弹窗，自成一块 */
const { t } = useI18n();
const notesModal = ref<InstanceType<typeof UpdateNotesModal> | null>(null);
function fmtIso(iso: string | null | undefined): string {
  if (!iso) return "—";
  const ts = Date.parse(iso);
  return Number.isFinite(ts) ? fmtTime(ts) : iso;
}


const lastChecked = computed(() => {
  const at = updateInfo.value?.checkedAt;
  return at ? fmtTime(at) : t("update.neverChecked");
});


const sourceText = computed(() => {
  const info = updateInfo.value;
  if (!info) return "—";
  return info.via === "browser" ? t("update.viaBrowser") : t("update.viaServer");
});

/* 后端版本号异步到手后再校一次，避免拿旧版本号跟 latest 比 */
watch(
  () => backendVersion.value,
  (v) => {
    if (v) void checkForUpdate(v);
  }
);
const { info: updateInfo, checking: updateChecking, hasUpdate, checkForUpdate } = useUpdateCheck();
</script>

<template>
        <!-- 关于 / 更新检查 -->
        <n-collapse-item :title="t('settings.aboutTitle')" name="about">
          <template #header-extra>
            <n-space align="center" :size="8">
              <n-tag v-if="hasUpdate" size="tiny" type="warning" :bordered="false">
                {{ t("update.available") }}
              </n-tag>
              <n-button size="tiny" :loading="updateChecking" @click="checkForUpdate(backendVersion, true)">
                {{ t("update.check") }}
              </n-button>
            </n-space>
          </template>
          <n-space vertical :size="12">
            <!-- 信息块：两列自适应，窄屏自动变一列；时间全部格式化过 -->
            <div class="about-grid">
              <div class="about-item">
                <div class="field-label">{{ t("update.current") }}</div>
                <div class="mono about-value">v{{ backendVersion || "—" }}</div>
              </div>
              <div class="about-item">
                <div class="field-label">{{ t("update.latest") }}</div>
                <div class="mono about-value">
                  {{ updateInfo?.latest ? "v" + stripV(updateInfo.latest) : t("update.never") }}
                </div>
              </div>
              <div class="about-item">
                <div class="field-label">{{ t("update.status") }}</div>
                <div class="about-value">
                  <n-tag v-if="hasUpdate" size="tiny" type="warning" :bordered="false">
                    {{ t("update.statusNew", { v: updateInfo?.latest ? "v" + updateInfo.latest : "" }) }}
                  </n-tag>
                  <n-tag v-else-if="updateInfo" size="tiny" type="success" :bordered="false">
                    {{ t("update.upToDate") }}
                  </n-tag>
                  <span v-else class="dim">{{ t("update.neverChecked") }}</span>
                </div>
              </div>
              <div class="about-item">
                <div class="field-label">{{ t("update.publishedAt") }}</div>
                <div class="mono about-value dim">{{ fmtIso(updateInfo?.publishedAt) }}</div>
              </div>
              <div class="about-item">
                <div class="field-label">{{ t("update.checkedAt") }}</div>
                <div class="mono about-value dim">{{ lastChecked }}</div>
              </div>
              <div class="about-item">
                <div class="field-label">{{ t("update.source") }}</div>
                <div class="about-value dim">{{ sourceText }}</div>
              </div>
            </div>

            <n-alert v-if="updateInfo?.error" type="warning" :bordered="false">
              {{ updateInfo.error }}
            </n-alert>

            <n-space align="center" :size="8">
              <n-button size="small" type="primary" @click="notesModal?.open()">
                {{ t("update.notesBtn") }}
              </n-button>
              <n-button
                v-if="updateInfo?.url"
                size="small"
                quaternary
                tag="a"
                :href="updateInfo.url"
                target="_blank"
                rel="noreferrer"
              >
                {{ t("update.openGithub") }}
              </n-button>
            </n-space>

            <UpdateNotesModal ref="notesModal" :version="backendVersion" />
          </n-space>
        </n-collapse-item>
      </n-collapse>

</template>
