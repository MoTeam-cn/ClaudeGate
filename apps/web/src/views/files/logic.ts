/**
 * files 视图的纯函数层：不依赖组件实例、不用 i18n（t 依赖 setup 作用域，搬不得）。
 * 字节格式化。
 */
export function sizeText(n: number): string {
  if (n < 1024) return n + " B";
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
  return (n / 1024 / 1024).toFixed(2) + " MB";
}
