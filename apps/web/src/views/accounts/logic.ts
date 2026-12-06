/**
 * 号池视图的纯函数层。只有不依赖组件实例、不用 i18n 的函数放这里 ——
 * useI18n 的 t、useNow 的 now 都只能在 setup 作用域里活，硬搬到 ts 顶层会抛错；
 * 试过整段搬 + 工厂/toRefs 的路线，响应性和绑定名对齐的成本远超收益，已放弃。
 * 所以这里的边界是诚实的：**能搬的只有真正纯的函数**。
 */

/** 从用户粘贴的 OAuth 回调里抽 code 与 state；没有 code= 参数时当作就是 code 本身 */
export function extractOAuth(input: string): { code: string; state: string } {
  const s = input.trim();
  if (!s) return { code: "", state: "" };
  const grab = (name: string): string => {
    /* 允许整段就以 code= 开头（用户可能只粘了查询串） */
    const m = new RegExp("(?:^|[?&#])" + name + "=([^&#\\s]+)").exec(s);
    return m ? decodeURIComponent(m[1]) : "";
  };
  const code = grab("code");
  const state = grab("state");
  /* 没有 code= 参数，说明用户直接贴的就是 code 本身 */
  return { code: code || s, state };
}
