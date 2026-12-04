<script setup lang="ts">
import { useDialog, useMessage, useNotification } from "naive-ui";

import { bindUi } from "../ui";

/**
 * 把 naive-ui 的三个提示 API 提到模块级。
 *
 * 为什么要这个组件：useMessage() 要求调用方**位于** <n-message-provider> 内部。
 * 但 provider 是 App.vue 自己渲染的，App.vue 的 setup 跑在它外面 ——
 * 在那里直接调会抛 "No outer <n-message-provider /> founded"。
 *
 * 这个组件渲染在 provider 里面，setup 里把 API 存进 ui.ts 的模块变量；
 * 之后 App.vue（以及任何组件）都能直接用 toast / dialog，
 * 视图里也直接 import { toast } 用，不再有第二种写法。
 */
bindUi(useMessage(), useDialog(), useNotification());
</script>

<template>
  <!-- 纯副作用组件，不渲染任何东西 -->
  <span style="display: none" />
</template>
