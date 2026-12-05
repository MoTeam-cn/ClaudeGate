# 开发

## 命令

仓库是 npm workspaces：

```text
apps/api    Fastify 服务（数据面 + 控制台 REST + 静态产物）
apps/web    控制台前端（Vue 3 + naive-ui + Vite）
packages/core  网关本体，不依赖 HTTP 框架
```

```bash
npm start            # 起网关（apps/api，默认 8080）
npm run dev          # 同上，带 --watch
npm run start:bun    # 用 Bun 直跑（TLS 指纹对齐的前提）
npm run build        # 构建控制台（apps/web → dist）
npm run typecheck    # core 的类型检查
npm run typecheck:api
npm run typecheck:web

npm test             # core 全套（1206 条断言）
npm run test:bun     # 同一套跑在 Bun 上
npm run test:api     # Fastify 路由端到端（60 条）
npm run spike        # 阶段 0 验证脚本（16 条）：hijack 流式 / 大 body / 并发
```

单独跑一个测试文件：

```bash
cd packages/core && node test/stream.test.ts
```

控制台开发：后端 8800 + Vite 5174，Vite 把 /api 代理到后端。
改完前端要 `npm run build` 产物才会进 `apps/web/dist`。

> Windows 上 Vite 构建可能报 `vite:esbuild-transpile remove ... Access is denied` ——
> 火绒拦了 %TEMP%。把 TEMP/TMP 指到项目内的 `.tmp/`（已在 .gitignore 里）。

## 测试构成

| 套件 | 断言数 | 覆盖 |
|---|---|---|
| smoke | 84 | 端到端主链路 |
| stego | 56 | 四个码位、日期位置、清洗、模式切换 |
| pool | 95 | 号池与调度 |
| usage | 74 | 四维 token、用量归一化、限流头、封印与恢复 |
| userid | 33 | 按号固定 device_id、键序、补齐、额外键保留、off 模式 |
| headers | 29 | beta 并集、头顺序逐位一致、凭据头原地改名、第三方客户端补规范头 |
| proxy | 27 | CONNECT 与 SOCKS5、认证、域名解析策略、故障 |
| transport | 6（Node）/ 10（Bun） | 默认通道保头序、fetch 通道的已知代价 |
| agent | 17 | node:sqlite（WAL / busy_timeout / 事务 / 主键冲突）与代理 Agent 猴补丁在当前运行时真的生效 |
| admin-api | 20 | 管理接口门面：鉴权、GET/POST 不互通、未知 action、建号链路、坏 body 不崩 |
| gateway-contract | 37 | 对着官方网关兼容指南逐条验：/api/hello、21 个真实抓包头的逐位透传、beta 原样、官方点名的响应头 |
| ja3 | 4（Node）/ 11（Bun） | 走 HTTP CONNECT 代理的 JA3 与真 Claude Code 逐位一致；通道选择规则 |
| oauth | 25 | 授权两段式全链路（mock 令牌/profile/用量端点）：自动查额度并落库、查询失败不影响建号、rejected 封印、console 模式不查且兑换失败要报错 |
| admin-key | 86 | 登录密钥的派发/单向派生/scrypt 存储/重置/接管；.env 读写；端到端 HTTP 鉴权与重置 |
| **合计** | **676**（Node）/ **684**（Bun） | |

测试全部监听 0 端口（随机端口），互不冲突，可以并行跑。

## 代码约定
- **`packages/core` 零运行时依赖**。只用 Node 内置模块，`dependencies` 是空的，加依赖前先想想能不能自己写。
  （`apps/api` 只加了 fastify 与 @fastify/static，`apps/web` 是 vue / naive-ui 那套）
- **TypeScript 直跑**。`tsconfig` 开了 `erasableSyntaxOnly`，所以不能用
  `enum`、命名空间、构造函数参数属性这些需要生成代码的语法
- 导入带 `.ts` 后缀（`allowImportingTsExtensions` + `rewriteRelativeImportExtensions`）
- 类型导入必须写 `import type`（`verbatimModuleSyntax`）
- `packages/core` 沿用上面三条（TS 直跑、带 `.ts` 后缀、import type）；
  `apps/web` 是 Vite 项目，反过来 —— import 不带扩展名，走 Bundler 解析

### 导入路径：不要写 `../../`

**前端**用 `@/`（=`apps/web/src`）：

```ts
import UsageBars from "@/components/UsageBars.vue";   // 而不是 ../../components/UsageBars.vue
```

配置在 `apps/web/vite.config.ts` 的 `resolve.alias` 与 `apps/web/tsconfig.json` 的 `paths`，
两边都要有：Vite 用于打包，tsconfig 用于 `vue-tsc` 检查。

**后端**用 Node 原生的 subpath imports（`package.json` 的 `imports` 字段）：

| 前缀 | 指向 | 用在哪 |
|---|---|---|
| `#core/` | `packages/core/src/` | core 自己的源码与测试 |
| `#api/` | `apps/api/src/` | api 自己的源码 |

```ts
import { detectExhaustion } from "#core/pool/exhaustion.ts";
import { createApp } from "#api/app.ts";
```

为什么后端不用 `@/`：`@` 是打包器的别名，Node 不认识；要让它认识就得挂自定义 loader，
而 `@/` 在两个包里指向不同目录，只能靠 loader 各自注册，多一层容易在容器里翻车的运行期魔法。
`#` 是 **Node 原生**支持的（`imports` 字段），Bun 也认，`tsc`（`moduleResolution: NodeNext`）也认，
不需要任何 loader。

注意映射写的是 `./src/*.ts`（带 `.ts`）：所以源码里 `#core/x` **不带扩展名**，
而同一目录内的相对导入仍然写 `./x.ts`。

编译产物（`npm run build:dist`）里 `tsc` 不会重写这类非相对说明符，
所以 `packages/core/scripts/fix-dist-imports.ts` 会在编译后把它们换成相对路径。

## 抓包脚本

仓库里有三个脚本，用来验证「真 Claude Code 到底发了什么」：

```bash
# 1. 起一个冒充 Anthropic 的抓包服务器
$env:PROBE_PORT="3100"; node test/capture-raw.ts
#    它把收到的每个请求原样写进 probe-raw/raw.jsonl

# 2. 让 Claude Code 指向它
claude --settings <一份把 ANTHROPIC_BASE_URL 指到 127.0.0.1:3100 的配置> -p "hi"

# 3. 把抓到的请求打进网关，逐头对比进出差异
node test/capture-compare.ts probe-raw/raw.jsonl
```

第三步会打印一张表：每个请求头「客户端发的 / 网关转给上游的 / 判定」，
外加**请求头顺序逐位对比**与 HTTP 版本对比。

```bash
# 4. 抓 TLS ClientHello 指纹（JA3），两边分别抓一次
node test/tls-probe.ts 3199
#    它只读第一个 TLS 记录就断开，所以自签证书不用管
#    把网关和 Claude Code 分别指到 127.0.0.1:3199，各抓一份对比
```

> 比对顺序时**必须按原始顺序重放**。如果拿 `req.headers` 那个对象重发，
> Node 会把 `Host` / `Connection` 补到末尾，量出来的是假差异 —— 这个坑踩过。

> 改 Claude Code 指向**必须用 `--settings`**。`~/.claude/settings.json` 里的 `env` 块
> 优先级高于 shell 环境变量，只改环境变量是不生效的。

## 踩过的坑

留着给以后的人（包括我自己）：

### 1. Agent 的 createConnection 会被静默忽略

```js
new http.Agent({ createConnection: fn })   // 无效
agent.createConnection = fn                 // 必须这样
```

写成前者的话，代理配置看起来生效、请求也返回 200，但实际一直在裸连。
是测试里「代理一条连接都没收到」才发现的。

### 2. 自定义隧道 socket 必须 resume

SOCKS5 握手期间为了不丢字节一直 `pause()`，交出去之前必须 `resume()`，
否则 Agent 挂上 `data` 监听也收不到数据，请求永远挂着。
HTTP CONNECT 路径没这问题（那条 socket 从没 pause 过），所以只测 CONNECT 会漏。

### 3. 正则里的斜杠要转义

```js
/^[a-zA-Z][a-zA-Z0-9+.-]*:///.test(s)    // 正则提前闭合，// 变注释，结果恒真
/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(s)  // 正确
```

用普通模板字符串写补丁时 `\/` 会被吃掉，要改用 `String.raw`。

### 4. 流式用量要每片同步抄

不能等 `await` 之后统一赋值 —— `res` 的 `close`（落库时机）可能抢先，
结果流式请求 token 全是 0。

### 5. anthropic-beta 只能并集

按同名覆盖会丢掉 `claude-code-20250219` 等标志，请求体里的 `thinking`
与 tool search 就失去声明了。

### 6. 头顺序：删了再加就跑到末尾

替换 `authorization` 时如果先 `delete` 再赋值，它会从第 2 位掉到倒数第 4 位。
头集合完全正确，顺序却变了 —— 而顺序本身是可观测的。
必须按 `req.rawHeaders` 逐对重建、在原下标就地改写。

### 7. content-length 别当逐跳头丢掉

丢了 Node 就退回 `transfer-encoding: chunked`，而真 Claude Code 发的是 `content-length`。
分帧方式同样是可观测的。要么按实际体长显式设置，要么让它原样流过。

### 8. 量顺序的时候别用 headers 对象重放

对比脚本如果拿 `req.headers`（解析后的对象）重建请求，Node 会把
`Host` / `Connection` 补到末尾，于是量出一个**根本不存在的差异**，
然后你去改一个没坏的地方。重放必须用 `rawHeaders` 逐对建对象。

## 加一个测试

往 `test/run-all.ts` 的 `files` 数组里加路径，再在 `package.json` 加一个
`test:<名字>` 脚本。测试文件的约定是：自己起 mock 上游、自己挑 0 端口、
结束时清理临时目录、最后打印 `PASS n  FAIL n` 并按失败数设置退出码。
