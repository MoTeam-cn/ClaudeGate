/**
 * db 视图的纯函数层：不依赖组件实例、不用 i18n（t 依赖 setup 作用域，搬不得）。
 * 写操作识别。
 */
export function looksLikeWrite(s: string): boolean {
  return /^\s*(insert|update|delete|replace)\b/i.test(s.replace(/\/\*[\s\S]*?\*\//g, " "));
}
