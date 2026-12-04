import { createRouter, createWebHashHistory } from "vue-router";
import type { RouteRecordRaw } from "vue-router";

import { NAV } from "../navigation";
import { getToken } from "../api/client";

/**
 * 路由从 NAV 派生 —— 加页面只改 navigation.ts。
 *
 * hash 模式：模板系统的挂载点是 /panel/t/<id>/，用 history 模式的话
 * 深链会打到后端去要一个不存在的文件。hash 不碰 pathname，挂哪都能跑。
 */
const VIEWS: Record<string, () => Promise<unknown>> = {
  overview: () => import("../views/OverviewView.vue"),
  accounts: () => import("../views/AccountsView.vue"),
  keys: () => import("../views/KeysView.vue"),
  requestLogs: () => import("../views/ReqLogsView.vue"),
  runtimeLogs: () => import("../views/RtLogsView.vue"),
  templates: () => import("../views/TemplatesView.vue"),
  settings: () => import("../views/SettingsView.vue")
};

const routes: RouteRecordRaw[] = [
  { path: "/login", name: "login", component: () => import("../views/LoginView.vue"), meta: { public: true } },
  /* NAV 已保证每个 name 都有视图，所以这里直接断言成路由记录数组 */
  ...(NAV.map((n) => ({
    path: n.path,
    name: n.name,
    component: VIEWS[n.name],
    meta: { nav: n.name }
  })) as RouteRecordRaw[]),
  { path: "/:pathMatch(.*)*", redirect: "/" }
];

export const router = createRouter({ history: createWebHashHistory(), routes });

router.beforeEach((to) => {
  if (to.meta.public) return true;
  if (!getToken()) return { name: "login", query: { next: to.fullPath } };
  return true;
});
