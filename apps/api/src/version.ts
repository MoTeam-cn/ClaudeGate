import fs from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * 网关版本号，给面板顶栏显示、给更新检查作对比基准。
 *
 * 优先读仓库根的 package.json（镜像里 package.json 也会在 /app 下）；
 * 读不到就用环境变量，再不行就 0.0.0 —— 版本号缺失不该让服务起不来。
 */
function detect(): string {
  if (process.env.CG_VERSION && process.env.CG_VERSION.trim()) return process.env.CG_VERSION.trim();
  try {
    const pkg = fileURLToPath(new URL("../../../package.json", import.meta.url));
    const parsed = JSON.parse(fs.readFileSync(pkg, "utf8")) as { version?: unknown };
    if (typeof parsed.version === "string" && parsed.version.trim()) return parsed.version.trim();
  } catch {
    /* 打包后没有 package.json 也很正常 */
  }
  return "0.0.0";
}

export const VERSION: string = detect();
