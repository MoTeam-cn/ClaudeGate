import { ref } from "vue";
import type { Ref } from "vue";
import { useMessage } from "naive-ui";
import { useI18n } from "vue-i18n";
import { errText } from "../api/client";

/**
 * 一次异步取数的三件套：loading / data / error。
 *
 * 之前每个页面都自己写一遍 "loading.value = true; try { ... } catch (e) { message.error('xxx失败：' + errText(e)) } finally { loading.value = false }"，
 * 六份几乎一样的代码，错误文案还是硬编码中文。
 * 现在只在 run() 里传一个 i18n 键，失败自动提示。
 */
export interface AsyncState<T> {
  data: Ref<T | null>;
  loading: Ref<boolean>;
  error: Ref<string>;
  /** 执行一次；失败会把错误写进 error 并弹提示 */
  run: (opts?: { silent?: boolean }) => Promise<T | null>;
}

export function useAsync<T>(loader: () => Promise<T>, errorKey = "common.loadFailed"): AsyncState<T> {
  const message = useMessage();
  const { t } = useI18n();
  const data = ref<T | null>(null) as Ref<T | null>;
  const loading = ref(false);
  const error = ref("");

  async function run(opts: { silent?: boolean } = {}): Promise<T | null> {
    if (!opts.silent) loading.value = true;
    try {
      const v = await loader();
      data.value = v;
      error.value = "";
      return v;
    } catch (e) {
      const msg = errText(e);
      error.value = msg;
      message.error(t(errorKey) + "：" + msg);
      return null;
    } finally {
      loading.value = false;
    }
  }

  return { data, loading, error, run };
}

/**
 * 一次「点了按钮要出结果」的操作。
 * 与 useAsync 的区别：不持有数据，只负责转圈、成功提示、失败提示、重抛。
 */
export function useAction() {
  const message = useMessage();
  const { t } = useI18n();
  const busy = ref("");

  async function exec<R>(
    key: string,
    fn: () => Promise<R>,
    opts: { success?: string; errorKey?: string } = {}
  ): Promise<R | null> {
    busy.value = key;
    try {
      const r = await fn();
      if (opts.success) message.success(t(opts.success));
      return r;
    } catch (e) {
      message.error(t(opts.errorKey ?? "common.opFailed") + "：" + errText(e));
      return null;
    } finally {
      busy.value = "";
    }
  }

  return { busy, exec };
}
