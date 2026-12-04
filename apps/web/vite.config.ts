import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";

/**
 * 开发期 /api 代理到 Fastify（8800）。
 * 生产由 Fastify 直接下发 dist，不需要代理。
 */
export default defineConfig({
  plugins: [vue()],
  server: {
    port: 5174,
    proxy: {
      "/api": { target: "http://127.0.0.1:8800", changeOrigin: true },
      "/healthz": { target: "http://127.0.0.1:8800", changeOrigin: true }
    }
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    /* 面板是内网工具，单独一个大 chunk 比一堆小文件好缓存 */
    chunkSizeWarningLimit: 1200
  }
});
