import { createApp } from "vue";
import { createPinia } from "pinia";
import naive from "naive-ui";

import App from "./App.vue";
import { router } from "./router";
import { i18n } from "./i18n";
import "./styles.css";

/*
 * 全量注册 naive-ui：内网面板，体积不是瓶颈（gzip 后 ~200KB），
 * 换来视图里直接用 <n-xxx> 不必每个文件写一堆 import。
 *
 * i18n 必须在 router 之前 use —— 路由守卫与页面 setup 都会立刻调 t()。
 */
createApp(App).use(createPinia()).use(i18n).use(router).use(naive).mount("#app");
