/**
 * 复制到剪贴板，带非安全上下文兜底。
 *
 * navigator.clipboard 只在安全上下文（https / localhost）可用；
 * 面板常见部署是 http://192.168.x.x —— API 压根不存在，直接调用只会报错。
 * 兜底：隐藏 textarea + document.execCommand("copy")，老但全兼容，
 * 必须同步发生在用户手势的调用栈里，所以不能先 await 别的异步。
 */
export async function copyText(text: string): Promise<boolean> {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      /* 权限拒绝等，继续走兜底 */
    }
  }
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  ta.style.left = "-9999px";
  document.body.appendChild(ta);
  ta.focus();
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  document.body.removeChild(ta);
  return ok;
}
