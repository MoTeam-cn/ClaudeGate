/**
 * request-logs 视图的纯函数层：不依赖组件实例、不用 i18n（t 依赖 setup 作用域，搬不得）。
 * n-tag 类型映射。
 */
export function outcomeType(o: string): "success" | "warning" | "error" | "default" {
  if (o === "ok") return "success";
  if (o === "blocked") return "warning";
  if (o === "error") return "error";
  return "default";
}

export function statusType(s: number | null): "success" | "warning" | "error" | "default" {
  if (!s) return "default";
  if (s < 300) return "success";
  if (s < 500) return "warning";
  return "error";
}
