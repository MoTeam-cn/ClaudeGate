/** 启动横幅。抽出来给 packages/core/src/index.ts 与 apps/api/src/server.ts 共用 */

export interface LoginKeyInfo {
  keyFile: string;
  envFile: string;
  envMirrored: boolean;
  masterFingerprint: string;
}

/**
 * 登录密钥横幅。刻意打成多行并带明显边框 —— 这是全流程里唯一一次出现明文，
 * 用户要在日志里一眼找到它。之后任何启动都不再打印。
 */
export function printLoginKey(key: string, port: number | string, info: LoginKeyInfo): void {
  const line = "=".repeat(72);
  const out = [
    "",
    line,
    "  面板登录密钥（只显示这一次，请立刻保存）",
    "",
    "      " + key,
    "",
    "  面板地址： http://<本机地址>:" + port + "/panel",
    "  主密钥在： " + info.keyFile + "（指纹 " + info.masterFingerprint + "）" +
      (info.envMirrored && info.envFile ? "，并已镜像到 " + info.envFile + " 的 ADMIN_SECRET" : ""),
    "  忘了密钥： 在面板「设置」里重置，或删掉 data/admin.json 重启重新派发",
    line,
    ""
  ];
  /* 走 console 而不是 log.info：这一条要能在日志里被单独看到，
     同时不进运行日志库，免得明文躺在数据库里 */
  console.log(out.join(String.fromCharCode(10)));
}
