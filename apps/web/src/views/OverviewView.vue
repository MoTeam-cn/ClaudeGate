<script setup lang="ts">
import { onMounted, ref, computed } from "vue";
import { NGrid, NGi, NCard, NStatistic, NSpin, NTag, NSpace, NText, useMessage } from "naive-ui";
import { get, errText } from "../api/client";

interface Pool {
  total: number; active: number; cooling: number; exhausted: number; disabled: number; error: number;
  sticky: number; keys: number; todayRequests: number; todayTokens: number;
  exhaustedAccounts: Array<{ id: string; label: string; until: number | null; reason: string | null }>;
}
interface Overview {
  publicUrl: string; guardMode: string; stegoMode: string; reqIdInResponse: string;
  injectMissing: boolean; upstreamBase: string; pool: Pool; keys: number;
  stats: Record<string, number>;
  today: { requests: number; tokens: number };
  tokenRefresh: { enabled: boolean; intervalSec: number; leadSec: number; lastRunAt: number | null;
    lastRefreshed: number; lastFailed: number; lastError: string | null; requestPathRefreshes: number };
}

const message = useMessage();
const data = ref<Overview | null>(null);
const loading = ref(true);

const cards = computed(() => {
  const p = data.value?.pool;
  if (!p) return [];
  return [
    { label: "号池总数", value: p.total },
    { label: "可用账号", value: p.active },
    { label: "冷却中", value: p.cooling },
    { label: "额度耗尽", value: p.exhausted },
    { label: "出错账号", value: p.error },
    { label: "已停用", value: p.disabled },
    { label: "API Key", value: data.value?.keys ?? 0 },
    { label: "今日请求", value: data.value?.today.requests ?? 0 }
  ];
});

async function load(): Promise<void> {
  loading.value = true;
  try {
    data.value = await get<Overview>("/overview");
  } catch (e) {
    message.error("读取概览失败：" + errText(e));
  } finally {
    loading.value = false;
  }
}

onMounted(load);

function ago(ts: number | null): string {
  if (!ts) return "还没跑过";
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (s < 60) return s + " 秒前";
  if (s < 3600) return Math.round(s / 60) + " 分钟前";
  return Math.round(s / 3600) + " 小时前";
}
</script>

<template>
  <div class="cg-page-head">
    <span class="cg-page-head__title">概览</span>
    <span class="cg-page-head__sub">号池与流量总览</span>
  </div>

  <n-spin :show="loading">
    <n-grid :cols="4" :x-gap="12" :y-gap="12" responsive="screen" item-responsive>
      <n-gi v-for="c in cards" :key="c.label">
        <n-card size="small">
          <n-statistic :label="c.label" :value="c.value" />
        </n-card>
      </n-gi>
    </n-grid>

    <n-grid :cols="2" :x-gap="12" :y-gap="12" style="margin-top: 12px;" responsive="screen" item-responsive>
      <n-gi>
        <n-card title="策略" size="small">
          <n-space vertical size="small">
            <n-text depth="3">出口地址：{{ data?.publicUrl || "（未设置 PUBLIC_URL）" }}</n-text>
            <n-text depth="3">上游：{{ data?.upstreamBase }}</n-text>
            <n-space size="small">
              <n-tag size="small" type="info">守卫 {{ data?.guardMode }}</n-tag>
              <n-tag size="small" type="warning">隐写 {{ data?.stegoMode }}</n-tag>
              <n-tag size="small" :type="data?.injectMissing ? 'success' : 'default'">
                补缺失头 {{ data?.injectMissing ? "开" : "关" }}
              </n-tag>
            </n-space>
          </n-space>
        </n-card>
      </n-gi>

      <n-gi>
        <n-card title="令牌巡检" size="small">
          <n-space vertical size="small">
            <n-space size="small" align="center">
              <n-tag size="small" :type="data?.tokenRefresh.enabled ? 'success' : 'default'">
                {{ data?.tokenRefresh.enabled ? "已启用" : "已关闭" }}
              </n-tag>
              <n-text depth="3" style="font-size: 12px;">
                每 {{ data?.tokenRefresh.intervalSec }} 秒扫一遍 · 提前 {{ data?.tokenRefresh.leadSec }} 秒刷
              </n-text>
            </n-space>
            <n-text depth="3" style="font-size: 12px;">上次巡检：{{ ago(data?.tokenRefresh.lastRunAt ?? null) }}</n-text>
            <n-text depth="3" style="font-size: 12px;">
              上轮刷新 {{ data?.tokenRefresh.lastRefreshed ?? 0 }} 个，失败 {{ data?.tokenRefresh.lastFailed ?? 0 }} 个
            </n-text>
            <n-text
              v-if="(data?.tokenRefresh.requestPathRefreshes ?? 0) > 0"
              type="warning"
              style="font-size: 12px;"
            >
              有 {{ data?.tokenRefresh.requestPathRefreshes }} 次是在请求路径上临时刷的 —— 说明巡检没覆盖住
            </n-text>
            <n-text v-if="data?.tokenRefresh.lastError" type="error" style="font-size: 12px;">
              {{ data?.tokenRefresh.lastError }}
            </n-text>
          </n-space>
        </n-card>
      </n-gi>
    </n-grid>
  </n-spin>
</template>
