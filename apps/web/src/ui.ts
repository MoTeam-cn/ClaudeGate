import { useDialog, useMessage, useNotification } from "naive-ui";
import type { DialogApi, MessageApi, NotificationApi } from "naive-ui";

/**
 * 提示类组件的统一出口。
 *
 * naive-ui 的 message / dialog / notification 必须在 <n-xxx-provider> **内部**调用，
 * 所以提供一个平台内的两个入口：
 *
 *   useUi()      —— 组件里用（内部调 naive 的 composable，必须在 provider 内）
 *   toast/dialog —— 任何地方用，包括 App.vue 这种「自己就是 provider」的组件
 *
 * 后者靠 components/UiBridge.vue 在 provider 内把 API 存到模块变量。
 */
let messageApi: MessageApi | null = null;
let dialogApi: DialogApi | null = null;
let notificationApi: NotificationApi | null = null;

export function bindUi(message: MessageApi, dialog: DialogApi, notification: NotificationApi): void {
  messageApi = message;
  dialogApi = dialog;
  notificationApi = notification;
}

function need<T>(api: T | null, name: string): T {
  if (api === null) {
    throw new Error(name + " 还没就绪：确认 App.vue 里渲染了 <ui-bridge />");
  }
  return api;
}

/**
 * 模块级入口：不依赖调用位置，App.vue / router / 普通 .ts 都能用。
 *
 * 还没绑定时**退到 console 而不是抛错**：一个提示组件没就绪就把整个应用炸掉，
 * 代价远大于少弹一条 toast。安装顺序真出问题时，控制台里看得见原因。
 */
function say(level: "success" | "error" | "warning" | "info", msg: string): void {
  if (messageApi === null) {
    const fn = level === "error" ? console.error : level === "warning" ? console.warn : console.info;
    fn("[toast:" + level + "] " + msg + "（UiBridge 还没挂载）");
    return;
  }
  messageApi[level](msg);
}

export const toast = {
  success(msg: string): void {
    say("success", msg);
  },
  error(msg: string): void {
    say("error", msg);
  },
  warning(msg: string): void {
    say("warning", msg);
  },
  info(msg: string): void {
    say("info", msg);
  }
};

export const dialogBox = {
  get api(): DialogApi {
    return need(dialogApi, "dialog");
  }
};

export const notify = {
  get api(): NotificationApi {
    return need(notificationApi, "notification");
  }
};

/**
 * 组件内写法：返回的是同一个全局 API。
 *
 * 早先这里直接 return useMessage()，结果 App.vue 一调用就炸（它在 provider 外面）。
 * 现在统一走模块级，调用位置不再有讲究。
 */
export function useUi() {
  return {
    get message(): MessageApi {
      return need(messageApi, "message");
    },
    get dialog(): DialogApi {
      return need(dialogApi, "dialog");
    },
    get notification(): NotificationApi {
      return need(notificationApi, "notification");
    }
  };
}
