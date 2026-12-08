/**
 * Webpack 配置。
 *
 * base 必须是 "./"（相对）：模板系统要把同一份产物挂到任意目录
 * （/panel/t/<模板 id>/…），只有相对资源路径做得到；配合 hash 路由。
 * publicPath 用 auto，跟着页面 URL 走。
 */
const { fileURLToPath } = require("node:url");
const path = require("node:path");
const { VueLoaderPlugin } = require("vue-loader");
const MiniCssExtractPlugin = require("mini-css-extract-plugin");
const HtmlWebpackPlugin = require("html-webpack-plugin");
const fs = require("node:fs");

/**
 * 把 public/manifest.json 拷进 dist。
 *
 * 后端的内置模板读的就是 dist/manifest.json（名称/描述/作者/版本）。
 * 之前没拷，面板「模板」页的内置项于是只剩一个 id —— name 显示 default、
 * 作者和描述全空，看起来就像「信息没了」。
 */
class CopyManifestPlugin {
  apply(compiler) {
    compiler.hooks.afterEmit.tap("CopyManifestPlugin", () => {
      const src = path.join(__dirname, "public", "manifest.json");
      const dir = compiler.options.output.path;
      if (!dir || !fs.existsSync(src)) return;
      fs.copyFileSync(src, path.join(dir, "manifest.json"));
    });
  }
}

/** 移动端断点 —— 与 src/styles/scss/_variables.scss 的 @mixin mobile 保持同一口径 */
const SCSS_SHARED = '@use "@/styles/scss/variables" as *;\n';

module.exports = (env, argv) => {
  const isProd = argv.mode === "production" || !argv.mode;
  return {
    mode: isProd ? "production" : "development",
    entry: { main: "./src/main.ts" },
    output: {
      path: path.resolve(__dirname, "dist"),
      /* 显式 "./"：产物里的 src="assets/…" 变成 src="./assets/…"，模板挂任意目录语义不变，且与旧断言一致 */
      publicPath: isProd ? "./" : "auto",
      filename: isProd ? "assets/[name].[contenthash:8].js" : "assets/[name].js",
      clean: true
    },
    resolve: {
      extensions: [".ts", ".js", ".vue"],
      alias: { "@": path.resolve(__dirname, "src") }
    },
    module: {
      rules: [
        { test: /\.vue$/, loader: "vue-loader" },
        { test: /\.ts$/, loader: "ts-loader", options: { appendTsSuffixTo: [/\.vue$/], transpileOnly: isProd } },
        { test: /\.css$/, use: [isProd ? MiniCssExtractPlugin.loader : "vue-style-loader", "css-loader"] },
        { test: /\.scss$/, exclude: /\.vue$/, use: [
            isProd ? MiniCssExtractPlugin.loader : "vue-style-loader",
            "css-loader",
            { loader: "sass-loader", options: { implementation: require("sass-embedded"), additionalData: SCSS_SHARED, webpackImporter: true } }
        ] },
        { test: /\.(woff2?|svg)$/, type: "asset/resource", /* filename 不带目录：CSS 里的相对 url 从 assets/ 出发正好；带 assets/ 会叠成 assets/assets/ */
          generator: { filename: "fonts/[name].[hash:8][ext]" } }
      ]
    },
    plugins: [
      new VueLoaderPlugin(),
      new MiniCssExtractPlugin({ filename: isProd ? "[name].[contenthash:8].css" : "[name].css" }),
      new HtmlWebpackPlugin({ template: "./index.html", filename: "index.html", inject: true }),
      new CopyManifestPlugin()
    ],
    devServer: {
      port: 5174,
      historyApiFallback: true,
      proxy: { "/api": { target: "http://127.0.0.1:8080", changeOrigin: true } }
    },
    optimization: {
      runtimeChunk: "single",
      splitChunks: {
        chunks: "async",
        cacheGroups: {
          naive: { test: /[\\/]node_modules[\\/]naive-ui/, name: "naive", chunks: "all", priority: 10 },
          vendor: { test: /[\\/]node_modules[\\/]/, name: "vendor", chunks: "initial", priority: 1 },
          /* codemirror/json-pretty 只在 db 页用，单独一块 */
          heavy: { test: /[\\/]node_modules[\\/](codemirror|@codemirror|vue-json-pretty)/, name: "heavy", chunks: "all" }
        }
      }
    },
    performance: { hints: isProd ? "warning" : false, maxAssetSize: 900 * 1024, maxEntrypointSize: 1200 * 1024 }
  };
};
