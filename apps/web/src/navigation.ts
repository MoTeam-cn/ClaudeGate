/**
 * 导航表 —— 加一个页面只改这里。
 *
 * 之前菜单写死在 App.vue、路由写死在 router/index.ts、页面标题写死在各页里，
 * 三处各来一遍，改个名字要动三个文件。现在唯一事实源是这张表：
 * 路由、侧栏菜单、页面标题都从它派生，文案走 i18n 的 nav.<name>。
 */
export interface NavItem {
  /** 路由名，同时是 i18n 键 nav.<name> */
  name: string;
  /** 路径 */
  path: string;
}

export const NAV: NavItem[] = [
  { name: "overview", path: "/" },
  { name: "accounts", path: "/accounts" },
  { name: "keys", path: "/keys" },
  { name: "requestLogs", path: "/request-logs" },
  { name: "runtimeLogs", path: "/runtime-logs" },
  { name: "templates", path: "/templates" },
  { name: "settings", path: "/settings" }
];
