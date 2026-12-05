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

const VIEWS: Record<string, () => Promise<unknown>> = {
  overview: () => import("@/views/OverviewView.vue"),
  accounts: () => import("@/views/AccountsView.vue"),
  keys: () => import("@/views/KeysView.vue"),
  requestLogs: () => import("@/views/ReqLogsView.vue"),
  runtimeLogs: () => import("@/views/RtLogsView.vue"),
  templates: () => import("@/views/TemplatesView.vue"),
  db: () => import("@/views/DbView.vue"),
  files: () => import("@/views/FilesView.vue"),
  api: () => import("@/views/ApiView.vue"),
  settings: () => import("@/views/SettingsView.vue")
};

const routes: RouteRecordRaw[] = [
  { path: "/login", name: "login", component: () => import("@/views/LoginView.vue"), meta: { public: true } },
  { path: "/", redirect: HOME },
  ...(NAV.map((n) => ({
    path: n.path,
    name: n.name,
    component: VIEWS[n.name],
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
