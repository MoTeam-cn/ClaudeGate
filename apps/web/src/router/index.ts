import { createRouter, createWebHistory } from "vue-router";
import type { RouteRecordRaw } from "vue-router";

import { NAV } from "../navigation";
import { ensureSession, markUnauthenticated } from "../api/session";
import { setUnauthorizedHandler } from "../api/client";

/**
 * 路由表从 NAV 派生 —— 加页面只改 navigation.ts。
 *
 * ===== 为什么是 history 而不是 hash =====
 * 地址栏里不该出现 <挂载点>#/accounts 这种东西：hash 既难看，又会被当成
 * 「同一个页面」而不触发某些工具的重载。用 history 之后 URL 就是真正的路径
 * （/panel/t/default/accounts），刷新由服务端回退到外壳。
 *
 * ===== 为什么 base 是算出来的 =====
 * 模板可以挂到任意目录（/panel/t/default/、/x9k2m/t/alt/…），而产物是一份、
 * 用相对资源路径。服务端下发外壳时会注入 <base href="<挂载点>/">，
 * 这里读 document.baseURI 就永远跟挂载点一致，不需要打包时知道它。
 */
export function routerBase(): string {
  const p = new URL(".", document.baseURI).pathname;
  return p.endsWith("/") ? p : p + "/";
}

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

export const router = createRouter({
  history: createWebHistory(routerBase()),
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
