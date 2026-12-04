import { createApp } from "vue";
import { createPinia } from "pinia";
import naive from "naive-ui";

import App from "./App.vue";
import { router } from "./router/index";
import "./styles.css";

/*
 * 全量注册 naive-ui。
 * 内网面板，体积不是瓶颈（gzip 后 ~200KB），换来的是视图里直接用 <n-xxx>
 * 不必每个文件写一堆 import —— 后面加页面会快很多。
 */
createApp(App).use(createPinia()).use(router).use(naive).mount("#app");
