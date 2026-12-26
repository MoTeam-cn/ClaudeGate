<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { NButton, NInput, NSpace, NTag } from "naive-ui";

import { apiBasePath, http } from "@/api/client";
import { toast } from "@/ui";

/**
 * 「试一试」：对标 Swagger 的 Try it out。
 *
 * 走同一个 axios 实例 —— 签名头、票据、信封全都和面板其他请求一致，
 * 不用在这里重造一套。展示原始响应（格式化 JSON），错误也照原样给。
 */
interface Endpoint {
  method: string;
  path: string;
  op: { summary?: string; requestBody?: { content?: Record<string, { example?: unknown }> } };
}

const props = defineProps<{ endpoint: Endpoint }>();
const { t } = useI18n();

const pathValues = ref<Record<string, string>>({});
const bodyText = ref("");
const sending = ref(false);
const result = ref<{ status: number; ok: boolean; text: string; ms: number } | null>(null);

/** 从 /api/accounts/:id/usage 里抠出 :id 这类占位符 */
const pathParams = computed(() => {
  const out: string[] = [];
  const re = /:([A-Za-z0-9_]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(props.endpoint.path))) out.push(m[1]);
  return out;
});

const hasBody = computed(() => props.endpoint.method !== "GET" && props.endpoint.method !== "DELETE");

const exampleBody = computed(() => {
  const ex = props.endpoint.op.requestBody?.content?.["application/json"]?.example;
  if (!ex || typeof ex !== "object") return "";
  return JSON.stringify(ex, null, 2);
});

watch(
  () => props.endpoint.path + props.endpoint.method,
  () => {
    pathValues.value = {};
    bodyText.value = exampleBody.value;
    result.value = null;
  },
  { immediate: true }
);

const resolvedPath = computed(() => {
  let p = props.endpoint.path;
  for (const [k, v] of Object.entries(pathValues.value)) {
    if (v) p = p.replace(":" + k, encodeURIComponent(v));
  }
  /*
   * 文档里的 path 已经带面板前缀（<PANEL_PATH>/api/…，来自 /openapi.json）；
   * axios 实例的 baseURL 就是这个前缀，所以把它削掉，只留 /accounts/:id 这类相对路径。
   */
  const base = apiBasePath();
  if (p.startsWith(base + "/")) p = p.slice(base.length);
  return p;
});

function parseBody(): unknown {
  const s = bodyText.value.trim();
  if (!s) return undefined;
  try {
    return JSON.parse(s);
  } catch {
    toast.warning(t("apiDocs.bodyInvalid"));
    throw new Error("invalid json");
  }
}

async function send(): Promise<void> {
  sending.value = true;
  const started = Date.now();
  try {
    const res = await http.request({
      url: resolvedPath.value,
      method: props.endpoint.method,
      data: hasBody.value ? parseBody() : undefined,
      validateStatus: () => true
    });
    result.value = {
      status: res.status,
      ok: res.status < 400,
      text: JSON.stringify(res.data, null, 2),
      ms: Date.now() - started
    };
  } catch (e) {
    result.value = { status: 0, ok: false, text: e instanceof Error ? e.message : String(e), ms: Date.now() - started };
  } finally {
    sending.value = false;
  }
}

function reset(): void {
  pathValues.value = {};
  bodyText.value = exampleBody.value;
  result.value = null;
}
</script>

<template>
  <div class="try-block">
    <div class="api-block-head">
      <span class="field-label">{{ t("apiDocs.tryTitle") }}</span>
      <n-space :size="6">
        <n-button size="tiny" @click="reset">{{ t("apiDocs.tryReset") }}</n-button>
        <n-button size="tiny" type="primary" :loading="sending" @click="send">
          {{ t("apiDocs.trySend") }}
        </n-button>
      </n-space>
    </div>

    <div v-if="pathParams.length" class="try-paths">
      <div v-for="p in pathParams" :key="p" class="try-path-row">
        <span class="mono dim try-path-label">:{{ p }}</span>
        <n-input v-model:value="pathValues[p]" size="small" :placeholder="t('apiDocs.tryPathHint')" />
      </div>
    </div>

    <n-input
      v-if="hasBody"
      v-model:value="bodyText"
      type="textarea"
      size="small"
      class="mono"
      :autosize="{ minRows: 4, maxRows: 12 }"
      :placeholder="t('apiDocs.tryBodyHint')"
    />

    <div v-if="result" class="try-result">
      <n-space :size="8" align="center">
        <n-tag size="tiny" :bordered="false" :type="result.ok ? 'success' : 'error'">
          {{ result.status || "ERR" }}
        </n-tag>
        <span class="dim" style="font-size: 11.5px">{{ result.ms }} ms</span>
      </n-space>
      <pre class="mono try-pre">{{ result.text }}</pre>
    </div>
  </div>
</template>
