import {
  CashOutline,
  ColorPaletteOutline,
  DocumentTextOutline,
  FolderOpenOutline,
  KeyOutline,
  NotificationsOutline,
  LayersOutline,
  ShuffleOutline,
  PeopleOutline,
  PulseOutline,
  ServerOutline,
  SettingsOutline,
  SpeedometerOutline,
  TerminalOutline
} from "@vicons/ionicons5";

/**
 * 导航表 —— 加一个页面只改这里。
 *
 * 侧栏菜单、路由、页面标题都从这一份派生，文案走 i18n 的 nav.<name>。
 * 路由用 hash（<面板路径>/#/accounts）：服务端只看得到 <面板路径>/，
 * 挂载点随便改、前面加反代都不用动。
 */
export interface NavItem {
  /** 路由名，同时是 i18n 键 nav.<name> */
  name: string;
  /** hash 路径（不含 #） */
  path: string;
  /** 侧栏图标 */
  icon: unknown;
  /** 分组标题的 i18n 键；相邻同一组只显示一次组名 */
  group: string;
}

export const NAV: NavItem[] = [
  { name: "overview", path: "/overview", icon: SpeedometerOutline, group: "nav.groupMonitor" },
  /* 号池放第二位：日常最高频的动作就是看还有没有号能用 */
  { name: "accounts", path: "/accounts", icon: PeopleOutline, group: "nav.groupMonitor" },
  /* 调度：看会话认谁、手动改绑 */
  { name: "dispatch", path: "/dispatch", icon: ShuffleOutline, group: "nav.groupMonitor" },
  { name: "requestLogs", path: "/request-logs", icon: PulseOutline, group: "nav.groupMonitor" },
  { name: "runtimeLogs", path: "/runtime-logs", icon: TerminalOutline, group: "nav.groupMonitor" },
  /* 花钱的事放监控组：跟请求量一起看才有意义 */
  { name: "usage", path: "/usage", icon: CashOutline, group: "nav.groupMonitor" },
  /* 风控信号与告警是一对：一个用来看趋势，一个用来「坏了喊我」 */
  { name: "signals", path: "/signals", icon: PulseOutline, group: "nav.groupMonitor" },
  { name: "alerts", path: "/alerts", icon: NotificationsOutline, group: "nav.groupMonitor" },
  { name: "keys", path: "/keys", icon: KeyOutline, group: "nav.groupConfig" },
  { name: "templates", path: "/templates", icon: ColorPaletteOutline, group: "nav.groupSystem" },
  /* 自助排查用：直接看库和文件，省得为了查一个字段去登服务器 */
  { name: "db", path: "/db", icon: ServerOutline, group: "nav.groupSystem" },
  { name: "files", path: "/files", icon: FolderOpenOutline, group: "nav.groupSystem" },
  /* 写模板的人要先知道有哪些接口，所以和模板放同一组 */
  { name: "api", path: "/api-docs", icon: DocumentTextOutline, group: "nav.groupSystem" },
  { name: "settings", path: "/settings", icon: SettingsOutline, group: "nav.groupSystem" }
];

export const HOME = NAV[0]?.path ?? "/overview";

/** 分组顺序（侧栏按这个渲染组标题） */
export const GROUPS = ["nav.groupMonitor", "nav.groupConfig", "nav.groupSystem"];

/** 备用图标，模板管理页里给「内置模板」用 */
export const BUILTIN_ICON = LayersOutline;