import { useMessage, useDialog, useNotification } from "naive-ui";

/**
 * 提示类组件的统一出口。
 *
 * naive-ui 的 message/dialog/notification 必须在 provider 内部 use，
 * 所以不能直接 import 了事。这里包一层，视图里统一写：
 *
 *   const { message } = useUi();
 *   message.error("…");
 */
export function useUi() {
  const message = useMessage();
  const dialog = useDialog();
  const notification = useNotification();
  return { message, dialog, notification };
}
