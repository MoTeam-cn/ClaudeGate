/**
 * 导航表 —— 加一个页面只改这里。
 *
 * 路由、顶栏菜单、页面标题都从这张表派生，文案走 i18n 的 nav.<name>。
 * 路由是 hash 形式：<面板路径>/#/accounts。用 hash 而不是 history，
 * 是因为面板可以挂在任意路径下、后面还可能有反代，hash 不会让服务端参与路由。
 */
export interface NavItem {
  /** 路由名，同时是 i18n 键 nav.<name> */
  name: string;
  /** hash 路径（不含 #） */
  path: string;
}

export const NAV: NavItem[] = [
  { name: "overview", path: "/overview" },
  { name: "accounts", path: "/accounts" },
  { name: "keys", path: "/keys" },
  { name: "requestLogs", path: "/request-logs" },
  { name: "runtimeLogs", path: "/runtime-logs" },
  { name: "templates", path: "/templates" },
  { name: "settings", path: "/settings" }
];

export const HOME = NAV[0]?.path ?? "/overview";
