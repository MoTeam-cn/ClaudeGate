import type { DialogApi, MessageApi, NotificationApi } from "naive-ui";

/**
 * 提示类组件的统一出口。
 *
 * naive-ui 的 message / dialog / notification 只能在 <n-xxx-provider> **内部**调用。
 * 但 App.vue 自己就是 provider 的宿主，它的 setup 在 provider 外面 ——
 * 在那里调 useMessage() 直接抛 "No outer <n-message-provider /> founded"。
 *
 * 所以对外只提供**模块级**入口（toast / dialogBox / notify），谁来调、在哪调都一样：
 * components/UiBridge.vue 渲染在 provider 之内，setup 里把三个 API 存进模块变量。
 * 不再导出「组件内专用」的版本 —— 两个入口只会让人纠结该用哪个。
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
