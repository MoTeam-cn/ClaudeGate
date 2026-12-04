import { createI18n } from "vue-i18n";
import type { I18n } from "vue-i18n";
import { computed, ref } from "vue";
import type { ComputedRef, Ref } from "vue";
import { zhCN, dateZhCN, enUS, dateEnUS } from "naive-ui";

import zhCNMessages from "./zh-CN";
import enUSMessages from "./en-US";

/**
 * 语言。
 *
 * 三处要同步，所以收在这里：
 *   1. vue-i18n 的词条
 *   2. naive-ui 自己的组件文案（分页、空状态、日期选择器…）
 *   3. <html lang>
 *
 * 只认两种：zh-CN / en-US。加语言 = 加一个词条文件 + 往 LOCALES 里加一行。
 */
export type LocaleCode = "zh-CN" | "en-US";

export interface LocaleOption {
  code: LocaleCode;
  label: string;
  /** naive-ui 的组件语言包 */
  naive: typeof zhCN;
  naiveDate: typeof dateZhCN;
}

export const LOCALES: LocaleOption[] = [
  { code: "zh-CN", label: "简体中文", naive: zhCN, naiveDate: dateZhCN },
  { code: "en-US", label: "English", naive: enUS, naiveDate: dateEnUS }
];

const STORAGE_KEY = "cg_locale";

function detect(): LocaleCode {
  const saved = localStorage.getItem(STORAGE_KEY);
  if (saved === "zh-CN" || saved === "en-US") return saved;
  return navigator.language.toLowerCase().startsWith("zh") ? "zh-CN" : "en-US";
}

export const i18n: I18n = createI18n({
  legacy: false,
  globalInjection: true,
  locale: detect(),
  fallbackLocale: "zh-CN",
  messages: { "zh-CN": zhCNMessages, "en-US": enUSMessages }
});

const current = ref<LocaleCode>(detect());

/** 全局单例的当前语言（App.vue 与各页面共用一份） */
export function useAppLocale(): {
  locale: Ref<LocaleCode>;
  naive: ComputedRef<LocaleOption["naive"]>;
  naiveDate: ComputedRef<LocaleOption["naiveDate"]>;
  setLocale: (code: LocaleCode) => void;
  /** 非组件环境（composable / 普通 .ts）也能用的 t */
  t: (key: string, params?: Record<string, unknown>) => string;
} {
  const naive = computed(() => (LOCALES.find((l) => l.code === current.value) ?? LOCALES[0]).naive);
  const naiveDate = computed(() => (LOCALES.find((l) => l.code === current.value) ?? LOCALES[0]).naiveDate);

  function setLocale(code: LocaleCode): void {
    current.value = code;
    /* vue-i18n 的 locale 是 Ref 兼容的，直接赋值 */
    (i18n.global.locale as unknown as Ref<string>).value = code;
    localStorage.setItem(STORAGE_KEY, code);
    document.documentElement.lang = code;
  }

  /*
   * 给非组件环境用的 t。
   * vue-i18n 的 global.t 读的是 locale 这个 ref，在组件渲染/computed 里调用
   * 依然会跟着语言切换重算，不会拿到陈旧的值。
   */
  function t(key: string, params?: Record<string, unknown>): string {
    const fn = i18n.global.t as unknown as (k: string, p?: Record<string, unknown>) => string;
    return fn(key, params);
  }

  document.documentElement.lang = current.value;
  return { locale: current, naive, naiveDate, setLocale, t };
}
