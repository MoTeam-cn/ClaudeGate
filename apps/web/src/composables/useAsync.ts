import { ref } from "vue";
import type { Ref } from "vue";
import { useMessage } from "naive-ui";
import { useI18n } from "vue-i18n";
import { errorText } from "../i18n/api";

/**
 * 一次异步取数的三件套：loading / data / error。
 *
 * 以前每个页面都自己写 "loading.value = true; try { ... } catch (e) { message.error('xxx失败：' + errText(e)) }
 * finally { loading.value = false }"，六份几乎一样的代码，错误文案还硬编码中文。
 * 现在只在 run() 里传一个 i18n 键，失败自动提示。
 */
export interface AsyncState<T> {
  data: Ref<T | null>;
  loading: Ref<boolean>;
  error: Ref<string>;
  run: (opts?: { silent?: boolean }) => Promise<T | null>;
}

export function useAsync<T>(loader: () => Promise<T>, errorKey = "common.loadFailed"): AsyncState<T> {
  const message = useMessage();
  const { t } = useI18n();
  const data = ref(null) as Ref<T | null>;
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
      const msg = errorText(e);
      error.value = msg;
      message.error(t(errorKey) + ": " + msg);
      return null;
    } finally {
      loading.value = false;
    }
  }

  return { data, loading, error, run };
}

/**
 * 一次「点了按钮要出结果」的操作。
 *
 * 返回值是 { ok, value } 而不是 value | null ——
 * 早先版本失败与「成功但返回 null」都是 null，调用方写 if (r !== null) 分不开这两种，
 * 按钮 loading 也就在错的时机收掉。现在必须显式看 ok。
 *
 * busy 是**当前在跑哪个操作**的键：同一个键绑到多个按钮上，就能各自转自己的圈，
 * 互不干扰（比如号池页每个账号的「查用量」同时点，各转各的）。
 */
export interface ActionOutcome<R> {
  ok: boolean;
  value: R | null;
}

export function useAction() {
  const message = useMessage();
  const { t } = useI18n();
  const busy = ref("");

  /** 这个键对应的工作是不是正在跑 */
  function isBusy(key: string): boolean {
    return busy.value === key;
  }

  async function exec<R>(
    key: string,
    fn: () => Promise<R>,
    opts: { success?: string; errorKey?: string } = {}
  ): Promise<ActionOutcome<R>> {
    busy.value = key;
    try {
      const value = await fn();
      if (opts.success) message.success(t(opts.success));
      return { ok: true, value };
    } catch (e) {
      message.error(t(opts.errorKey ?? "common.opFailed") + ": " + errorText(e));
      return { ok: false, value: null };
    } finally {
      busy.value = "";
    }
  }

  return { busy, isBusy, exec };
}
