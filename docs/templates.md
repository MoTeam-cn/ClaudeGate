# 模板（控制台前端）

控制台的前端是**可整套替换**的。所谓「模板」就是一个前端产物目录，后端只做三件事：
挑一个目录、把它当静态站点发出去、告诉你现在用的哪个。

## 一条硬规则：所有模板共用同一个地址

挂载点永远是 `<PANEL_PATH>/`（默认 `/panel/`），**URL 里不出现模板 id**。
「现在用哪个」是后端的一个设置项（`activeTemplate`），换模板刷新页面即可，不用改书签。

要做到这一点，模板产物必须满足两条：

| 要求 | 怎么做 | 不满足会怎样 |
|---|---|---|
| 资源路径**相对** | Vite 里 `base: "./"` | 挂在 `/panel/` 时资源 404 |
| 路由走 **hash** | `createWebHashHistory()`，地址形如 `#/db` | 刷新子页面 404，或 pathname 被前端改写 |

因为服务端只能看到 `<PANEL_PATH>/` 这个前缀，任何「写死的绝对路径」都会在换挂载点时炸掉。

## 目录结构

```text
<DATA_DIR>/templates/<id>/
├── index.html          # 必需
├── assets/…            # 你的产物
└── manifest.json       # 必需（多语言，见下）
```

- `<id>`：目录名，只允许小写字母、数字与 `. _ -`（`^[a-z0-9][a-z0-9._-]{0,63}$`）
- 用户模板根目录：默认 `/data/templates`（`DATA_DIR` 下的 `templates/`），面板「模板」页会显示实际路径并可直接复制
- 内置模板：镜像里的 `apps/web/dist`，id 固定 `default`，删不掉

## manifest.json：**必须多语言**

```json
{
  "id": "my-console",
  "version": "1.0.0",
  "author": "you",
  "name": {
    "zh-CN": "我的控制台",
    "en-US": "My console"
  },
  "description": {
    "zh-CN": "一句话说明",
    "en-US": "One-line description"
  }
}
```

| 字段 | 必需 | 说明 |
|---|---|---|
| `name` | ✅ | **对象**，必须同时有 `zh-CN` 与 `en-US` |
| `description` | ✅ | 同上 |
| `version` | 可选 | 显示用，缺省 `0.0.0` |
| `author` | 可选 | 显示用 |

缺任何一种语言，模板会被标成**注册不合格**：列表里能看到（并写明缺了哪个字段），但**不能启用、不能切换**。
老的字符串写法 `"name": "我的控制台"` 等同于只给了 `zh-CN`，因此对用户模板一律不合格 —— 这是有意的：
面板切成英文时不该露出没翻译的中文名字。

注册不合格时接口会直接把这个原因回给你：

```json
{
  "code": "CONFLICT",
  "msg": "manifest.json 缺少多语言字段：name.en-US、description.en-US。要求形状：{\"name\":{\"zh-CN\":\"…\",\"en-US\":\"…\"},\"description\":{…}}"
}
```

## 注册 / 切换 / 停用

**注册不需要上传接口**：把产物目录丢进 `<DATA_DIR>/templates/<id>/` 就算注册完成，
列表每次请求都重扫磁盘（热扫描），**不用重启容器**。

| 操作 | 接口 |
|---|---|
| 列出模板（含 `active` / `enabled` / `valid` / `invalidReason` / 多语言表） | `GET <PANEL_PATH>/api/templates` |
| 切换到某个模板 | `POST <PANEL_PATH>/api/templates/<id>/activate` |
| 启用 / 停用 | `POST <PANEL_PATH>/api/templates/<id>/enabled` body `{ "enabled": true }` |
| 注销（删目录） | `DELETE <PANEL_PATH>/api/templates/<id>` |

约束：

- 停用的模板不出现在可切换范围内，也不允许被激活
- 正在使用的那个不能停用、不能删除（避免面板当场消失）
- 内置 `default` 不能删除

## 后端怎么把面板发出去

```text
GET <PANEL_PATH>/            → 当前模板的 index.html
GET <PANEL_PATH>/assets/*    → 当前模板目录里的文件（只读、防路径穿越）
```

切换模板只是改 `activeTemplate` 设置项，地址不变，所以换完刷新页面就行。

## 面板里就有接口文档

写模板要知道有哪些接口：面板「API 文档」页（`#/api-docs`）按分组列出全部 REST 接口与中英摘要，
数据来自 **`GET <PANEL_PATH>/api/openapi.json`**（OpenAPI 3.1，可直接喂给 Swagger UI / Postman / 代码生成）。

这份规范由 `packages/core/src/admin/api-spec.ts` 里的一张表生成 —— 改接口时记得同步那张表，
否则文档会落后于实现。

## 本地开发一个模板

1. 随便建个项目（不必是 Vue）。Vite 的话：

```ts
// vite.config.ts
export default defineConfig({
  base: "./",              // 必须相对
  build: { outDir: "dist" }
});
```

2. 路由用 hash：

```ts
createRouter({ history: createWebHashHistory(), routes });
```

3. `npm run build`，把 `dist/` 整个丢到 `<DATA_DIR>/templates/my-console/`，

4. 写上 `manifest.json`（双语！），刷新面板的「模板」页 → 卡片出现 → 点「切换到这个」。

调试建议：

- 404 资源 → 先查 `base` 是不是 `"./"`，再看产物里有没有写死 `/assets/…`
- 刷新 404 → 路由不是 hash
- 卡片标红「注册不合格」→ 看 tooltip 里缺的是哪个语言的哪个字段
- 想看后端到底扫到了什么：`GET <PANEL_PATH>/api/templates` 会回完整条目
- 想知道有哪些接口：面板「API 文档」页，或直接读 `GET <PANEL_PATH>/api/openapi.json`

容器部署时**只有面板会用到的三份文档**进镜像（`templates.md` / `panel.md` / `configuration.md`，落在 `/app/docs`），
内部调研与风险笔记不跟着发布；「文件」页的 `docs` 根在容器里因此也是可用的；
面板里指文档的按钮都是 `#/files?root=docs&path=…` 这种深链，点一下就能读。

## 与日志语言的关系

后端日志的文案走 `packages/core/src/i18n/log.ts` 的键表，语言由 `LOG_LOCALE` 决定（默认 `zh-CN`）。
模板的 manifest 与它无关：manifest 是**给面板显示用的**，日志语言是**给运维看的**，两者互不影响。
