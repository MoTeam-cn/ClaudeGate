import { h } from "vue";
import type { Component } from "vue";
import { NIcon } from "naive-ui";

/**
 * naive-ui 的菜单要的是「返回 vnode 的函数」，不是组件本身。
 * 这个小工具在几处菜单/按钮里复用，省得每处各写一遍 h(NIcon…)。
 */
export function renderIcon(icon: Component, size = 17) {
  return () => h(NIcon, { size }, { default: () => h(icon) });
}
