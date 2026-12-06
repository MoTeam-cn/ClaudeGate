/**
 * api-docs 视图的纯函数层：不依赖组件实例、不用 i18n（t 依赖 setup 作用域，搬不得）。
 * 行键 / JSON 序列化 / 基址。
 */

interface Row {
  method: string;
  path: string;
}
export function jsonOf(v: unknown): string {
  try {
    return JSON.stringify(v, null, 2);
  } catch {
    return String(v);
  }
}

export function keyOf(r: Row): string {
  return r.method + " " + r.path;
}

export function baseUrl(): string {
  return typeof location === "undefined" ? "" : location.origin;
}
