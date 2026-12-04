import { createRouter, createWebHashHistory } from "vue-router";
import type { RouteRecordRaw } from "vue-router";
import { getToken } from "../api/client";

/**
 * 用 hash 路由：面板常被反代到子路径下，history 模式要额外配 publicPath，
 * hash 不用，拉到哪都能跑。
 */
const routes: RouteRecordRaw[] = [
  { path: "/login", name: "login", component: () => import("../views/LoginView.vue"), meta: { public: true } },
  { path: "/", name: "overview", component: () => import("../views/OverviewView.vue") },
  { path: "/accounts", name: "accounts", component: () => import("../views/AccountsView.vue") },
  { path: "/keys", name: "keys", component: () => import("../views/KeysView.vue") },
  { path: "/reqlogs", name: "reqlogs", component: () => import("../views/ReqLogsView.vue") },
  { path: "/rtlogs", name: "rtlogs", component: () => import("../views/RtLogsView.vue") },
  { path: "/settings", name: "settings", component: () => import("../views/SettingsView.vue") },
  { path: "/:pathMatch(.*)*", redirect: "/" }
];

export const router = createRouter({
  history: createWebHashHistory(),
  routes
});

router.beforeEach((to) => {
  if (to.meta.public) return true;
  if (!getToken()) return { name: "login" };
  return true;
});
