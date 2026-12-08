import { createRouter, createWebHashHistory } from "vue-router";
import type { RouteRecordRaw } from "vue-router";

import { NAV, HOME } from "@/navigation";
import { ensureSession, markUnauthenticated } from "@/api/session";
import { setUnauthorizedHandler } from "@/api/client";

/**
 * 路由：hash 模式，地址形如 <面板路径>/#/accounts。
 *
 * ===== 为什么不是 history =====
 * 模板可以挂在任意路径下（/panel/、/x9k2m/…），后面还可能套一层反代。
 * history 模式要求服务端把每个深链都回成外壳，多一处配置就多一处出错的机会；
 * hash 天然不参与服务端路由，换挂载路径、加反代都不用跟着改。
 *
 * ===== base 是算出来的 =====
 * 面板固定挂在 <PANEL_PATH>/ 下，当前 document 的 pathname 就是那个前缀，
 * 直接用它当 base，打包时不需要知道挂载点。
 */
export function routerBase(): string {
  const p = window.location.pathname || "/";
  return p.endsWith("/") ? p : p + "/";
}

/* 视图样式：随视图 chunk 异步加载（scoped 语义由类名前缀保证 —— 见各 styles.scss 头注释） */
const VIEW_STYLES: Record<string, () => Promise<unknown>> = {
  accounts: () => import("@/views/accounts/styles.scss"),
  dispatch: () => import("@/views/dispatch/styles.scss"),
  overview: () => import("@/views/overview/styles.scss"),
  api: () => import("@/views/api-docs/styles.scss"),
  runtimeLogs: () => import("@/views/runtime-logs/styles.scss"),
  requestLogs: () => import("@/views/request-logs/styles.scss"),
  db: () => import("@/views/db/styles.scss"),
  files: () => import("@/views/files/styles.scss"),
  settings: () => import("@/views/settings/styles.scss"),
  templates: () => import("@/views/templates/styles.scss"),
  usage: () => import("@/views/usage/styles.scss"),
  alerts: () => import("@/views/alerts/styles.scss"),
  signals: () => import("@/views/signals/styles.scss")
};

const VIEWS: Record<string, () => Promise<unknown>> = {
  overview: () => import("@/views/overview/index.vue"),
  accounts: () => import("@/views/accounts/index.vue"),
  dispatch: () => import("@/views/dispatch/index.vue"),
  keys: () => import("@/views/keys/index.vue"),
  requestLogs: () => import("@/views/request-logs/index.vue"),
  runtimeLogs: () => import("@/views/runtime-logs/index.vue"),
  templates: () => import("@/views/templates/index.vue"),
  db: () => import("@/views/db/index.vue"),
  files: () => import("@/views/files/index.vue"),
  api: () => import("@/views/api-docs/index.vue"),
  settings: () => import("@/views/settings/index.vue"),
  usage: () => import("@/views/usage/index.vue"),
  alerts: () => import("@/views/alerts/index.vue"),
  signals: () => import("@/views/signals/index.vue")
};

const routes: RouteRecordRaw[] = [
  { path: "/login", name: "login", component: () => import("@/views/login/index.vue"), meta: { public: true } },
  { path: "/", redirect: HOME },
  ...(NAV.map((n) => ({
    path: n.path,
    name: n.name,
    component: async () => {
      /* 样式与组件并行加载；各自缓存，重复进入不重复请求 */
      const [mod] = await Promise.all([VIEWS[n.name](), VIEW_STYLES[n.name]?.() ?? Promise.resolve()]);
      return (mod as { default: unknown }).default;
    },
    meta: { nav: n.name }
  })) as RouteRecordRaw[]),
  /* 未知路由回首页 —— 比停在空白页好，且 hash 路由本来就没有 404 语义 */
  { path: "/:pathMatch(.*)*", redirect: HOME }
];

export const router = createRouter({
  history: createWebHashHistory(routerBase()),
  routes
});

router.beforeEach(async (to) => {
  if (to.meta.public) return true;
  if (await ensureSession()) return true;
  return { name: "login", query: { next: to.fullPath } };
});

/* 任何接口回 401 都说明票据没了 —— 清状态并送回登录页（client.ts 只负责通知） */
setUnauthorizedHandler(() => {
  markUnauthenticated();
  const current = router.currentRoute.value;
  if (current.name !== "login") {
    void router.replace({ name: "login", query: { next: current.fullPath } });
  }
});
