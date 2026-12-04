import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";

/**
 * 开发期 /api 代理到 Fastify（8800）。
 * 生产由 Fastify 用 @fastify/static 下发 dist，不需要代理。
 *
 * base 必须是 /panel/ —— 产物挂在 /panel 下，默认的 / 会让资源 404。
 * 路由用 hash 模式，所以不需要 SPA 深链回退。
 */
export default defineConfig({
  base: "/panel/",
  plugins: [vue()],
  server: {
    port: 5174,
    proxy: {
      "/api": { target: "http://127.0.0.1:8800", changeOrigin: true }
    }
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    chunkSizeWarningLimit: 1200
  }
});
