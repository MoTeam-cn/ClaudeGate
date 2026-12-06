import { createApp } from "vue";
import { createPinia } from "pinia";
import naive from "naive-ui";

import App from "./App.vue";
import { router } from "./router";
import { i18n } from "./i18n";
import claudeIcon from "./assets/claude.svg";
import "./styles.scss";
import { setSignProvider } from "@/api/client";
import { setAfterLogin } from "@/api/session";
import { resetSigner, signHeaders } from "@/api/sign";

/* 签名能力在这里注入 —— client.ts / session.ts 不直接依赖签名实现，
   这样 Node 里跑的单测可以只 import 它们而不拖进浏览器专属代码。 */
setSignProvider(signHeaders);
setAfterLogin(resetSigner);

/**
 * 把地址栏收敛成 <面板路径>/#/<页面>。
 *
 * 手敲 /panel#/index 或者从别处粘过来时，很可能少了那个斜杠或者少了 # 后面的 /。
 * 浏览器在跟 302 时一般会保留 #，但一旦有任何一跳丢了它，用户看到的就是
 * 一个空白面板。启动前统一补一次，比事后猜原因便宜。
 */
function normalizeAddress(): void {
  const path = window.location.pathname || "/";
  const hash = window.location.hash || "";

  /* /panel → /panel/ ；没有 hash 时交给服务端 302，不在这里抢着改 */
  if (!path.endsWith("/")) {
    window.location.replace(path + "/" + hash);
    return;
  }
  /* #index → #/index */
  if (hash && !hash.startsWith("#/")) {
    window.location.replace(path + "#/" + hash.replace(/^#+/, ""));
  }
}

normalizeAddress();

/**
 * 站点图标。
 *
 * 走打包器而不是 public/：面板可以挂在任意前缀下，写死 /favicon.ico 会 404。
 * 图标直接 import 进来的 SVG（会被内联成 data URI），所以路径问题根本不存在。
 */
function setFavicon(href: string): void {
  for (const el of Array.from(document.querySelectorAll('link[rel="icon"], link[rel="shortcut icon"]'))) {
    el.remove();
  }
  const link = document.createElement("link");
  link.rel = "icon";
  link.type = "image/svg+xml";
  link.href = href;
  document.head.appendChild(link);
}

setFavicon(claudeIcon);

/*
 * 全量注册 naive-ui：内网面板，体积不是瓶颈（gzip 后 ~200KB），
 * 换来视图里直接用 <n-xxx> 不必每个文件写一堆 import。
 *
 * i18n 必须在 router 之前 use —— 路由守卫与页面 setup 都会立刻调 t()。
 */
createApp(App).use(createPinia()).use(i18n).use(router).use(naive).mount("#app");
