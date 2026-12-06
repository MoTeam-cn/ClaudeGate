import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";

/**
 * 开发期 /api 代理到 Fastify（8080）。
 * 生产由 Fastify 的模板系统下发产物，挂载点在 /panel/t/<模板 id>/。
 *
 * base 必须是 "./"（相对），不能是 "/" 或写死的 "/panel/" ——
 * 模板系统要能把同一份产物挂到任意目录（/panel/t/a/、/panel/t/b/…），
 * 只有相对资源路径才做得到。配合 hash 路由，URL 的 pathname 不会被前端改写。
 */
export default defineConfig({
  base: "./",
  css: {
    preprocessorOptions: {
      scss: {
        /* 每个 <style lang="scss"> 自动拿到共享变量与混合，不用手写 @use */
        additionalData: '@use "@/styles/scss/variables" as *;\n'
      }
    }
  },
  plugins: [vue()],
  resolve: {
    /* 源码里一律 `@/xxx`，不要 `../../../xxx` —— 目录一挪就全烂 */
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) }
  },
  server: {
    port: 5174,
    proxy: {
      "/api": { target: "http://127.0.0.1:8080", changeOrigin: true }
    }
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    chunkSizeWarningLimit: 1200
  }
});
