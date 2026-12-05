# ClaudeGate

把多个 Claude 账号聚合成一个号池，对外只暴露标准的 **Anthropic** 与 **OpenAI** 协议，
并顺手把指纹、时区、隐写标记这些风控面收干净。

零运行时依赖 —— 只用 Node 内置模块（含 `node:sqlite`）。TypeScript 直跑，也可以编译后部署。

## 它能做什么

| 能力 | 说明 |
|---|---|
| **号池调度** | 会话粘性 + 加权轮询 + 故障转移，单号限流不拖累整体 |
| **指纹稳定化** | 按 API Key 选策略；第三方客户端被强制补成 Claude Code 的样子 |
| **隐写拦截** | 拦下旧版 Claude Code 把「中国时区 / 命中域名名单」回传上游的标记 |
| **用量与额度** | token 四维统计，可查上游用量，额度耗尽自动封印账号、到点自动恢复 |
| **出站代理** | `http` / `https` / `socks5` / `socks5h`，用于固定出口 IP |
| **出口自检** | 启动时带代理与不带代理各查一次出口 IP，两次相同即判为代理没生效并拒绝启动 |
| **上下文限制** | 按模型配窗口与最大输出，输入超限的请求在发上游之前拦掉（`/compact` 放行） |
| **身份校验** | 校验请求体的归因头与身份行，挡掉手搓脚本与别的客户端 |
| **模型发现** | `/v1/models` 带上下文窗口与最大输出，供客户端按模型决定压缩线 |
| **控制台** | Vue 3 + naive-ui：概览、号池、API Key、请求日志、运行日志、设置；启动一次之后全在控制台里操作 |
| **出口检测** | 面板里随时重跑出口自检，换了代理不用重启就能验 |
| **模型映射** | 按模型配上下文上限与隐藏清单，没配的走兜底值 |
| **更新提示** | 顶栏版本徽标查 GitHub Releases，有新版本时点亮并给发布页链接 |

## 快速开始

```bash
node -v                 # 需要 22.6+；node:sqlite 在 23.4+ 免标志
cp .env.example .env    # 至少改 PUBLIC_URL；控制台登录密钥首次启动自动派发
npm start
```

打开 `http://127.0.0.1:8080/panel` 就是控制台。首次启动会在日志里打印一次登录密钥（`cgk_` 开头），
首次进入时填它，存在浏览器 localStorage 里，之后免填。忘了就在「设置」里重置。

控制台能做的：加号（OAuth 授权 / 贴 refresh_token / 贴 Console Key / 批量导入）、
看每个号的额度与冷却倒计时、刷凭证、导出号池、签发带模型与协议白名单的 Key、
翻请求日志与运行日志、改守卫策略、配模型上下文上限与隐藏清单、跑出口检测、检查更新。

Docker：

```bash
docker run -d --name claudegate --restart unless-stopped \
  -p 27666:8800 \
  -v claudegate-data:/data \
  ghcr.io/moteam-cn/claudegate:latest
```

升级就是重建容器（`docker pull` 不会替换正在跑的容器）。面板顶栏会提示有新版本，
但**升级动作始终由你手动做**，网关不会自己换镜像：

```bash
docker compose -f deploy/docker-compose.yml pull && docker compose -f deploy/docker-compose.yml up -d
```

国内拉不动就把镜像名换成 `ghcr.nju.edu.cn/moteam-cn/claudegate:latest`（匿名直通，实测可用）。

容器内固定监听 8800，左边宿主机端口随便改。首次启动用 `docker logs claudegate` 拿控制台登录密钥；
主密钥存在 `/data/admin.json`，跟着卷一起持久化。

镜像目前是公开的，匿名就能拉。国内直连 ghcr 慢的话换镜像站，详见[部署](docs/deployment.md)。

## 文档

| 文档 | 内容 |
|---|---|
| [快速开始](docs/getting-started.md) | 启动、控制台导览、对外接口、两种客户端接入 |
| [配置](docs/configuration.md) | 全部环境变量与控制台可改项 |
| [部署](docs/deployment.md) | systemd、Docker、GHCR、反向代理 |
| [Anthropic 检测面](docs/anthropic-detection.md) | 官方网关契约、真实抓包头清单、JA3 的边界 |
| [指纹与隐写](docs/fingerprint.md) | 两种 Key 策略、规范头注入、隐写码位表、请求 ID |
| [用量与额度](docs/usage-quota.md) | token 统计、上游用量查询、额度耗尽封印与恢复 |
| [出站代理](docs/proxy.md) | 四种代理协议、覆盖范围、排查 |
| [控制台](docs/panel.md) | Vue 3 + naive-ui 的页面、REST 接口与缓存策略 |
| [模板](docs/templates.md) | 换整套控制台前端：目录结构、双语 manifest、热扫描与接口 |
| [架构](docs/architecture.md) | 请求生命周期、模块地图、存储与调度 |
| [开发](docs/development.md) | 命令、测试构成、抓包脚本、踩过的坑 |
| [已知风险](docs/risks.md) | 条款、版本、安全注意事项 |
| [Fastify 改造记录](docs/rewrite-fastify-naiveui.md) | 为什么要换掉手写面板、迁移过程与踩过的坑 |
| [设计规格](docs/SPEC.md) | 锁定的设计规格与实现状态 |

## 许可

Apache-2.0，见 [LICENSE](LICENSE)。

用之前请读一遍[已知风险](docs/risks.md)。
