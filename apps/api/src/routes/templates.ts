import fs from "node:fs";
import { L } from "@claudegate/core/src/i18n/log.ts";
import path from "node:path";

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import type { TemplateRegistry } from "#api/templates/registry";
import type { GatewayRuntime } from "@claudegate/core/src/server.ts";
import { openApiDocument } from "@claudegate/core/src/admin/api-spec.ts";
import { readJsonBody } from "#api/http";
import { fail, ok } from "#api/reply";

/**
 * 模板管理接口。
 *
 * 读：有哪些模板、各自来源与版本、当前用哪个、哪些被停用
 * 写：切换、启用/停用、注销
 *
 * 所有模板都挂在同一个地址 <PANEL_PATH>/ 上 —— URL 里没有模板 id。
 * 「现在用哪个」纯粹是后端的一个设置项，换模板只要刷新页面。
 *
 * 「注册」不需要上传接口：把一个打好包的产物丢进 DATA_DIR/templates/<id>/ 就算注册了，
 * 列表下次请求就看得见（热扫描）。
 */
export function registerTemplateRoutes(
  app: FastifyInstance,
  runtime: GatewayRuntime,
  registry: TemplateRegistry,
  apiBase: string
): void {
  app.get(apiBase + "/templates", async (req: FastifyRequest) => {
    return ok(req, {
      active: registry.activeId(),
      userDir: registry.userDir(),
      templates: registry.views()
    });
  });

  app.post(apiBase + "/templates/:id/activate", async (req: FastifyRequest, reply: FastifyReply) => {
    const id = String((req.params as Record<string, string>).id ?? "");
    if (!registry.activate(id)) {
      /* 停用的模板不能激活，所以这里 400 比 404 更贴近事实 */
      const entry = registry.get(id);
      if (entry && !entry.valid) return fail(req, reply, "CONFLICT", 409, entry.invalidReason);
      if (entry) return fail(req, reply, "CONFLICT", 409, "模板已被停用，先启用再切换");
      return fail(req, reply, "TEMPLATE_NOT_FOUND", 404);
    }
    runtime.log.info(L("panel.templateActivated", { id }));
    return ok(req, { active: registry.activeId() });
  });

  /* 启用 / 停用。停用 = 从可切换范围里拿掉，不影响磁盘上的产物 */
  app.post(apiBase + "/templates/:id/enabled", async (req: FastifyRequest, reply: FastifyReply) => {
    const id = String((req.params as Record<string, string>).id ?? "");
    /* body 是原始流（框架不解析），必须自己读 */
    const body = await readJsonBody(req);
    const enabled = body.enabled !== false;
    const r = registry.setEnabled(id, enabled);
    if (!r.ok) return fail(req, reply, "CONFLICT", 409, r.reason);
    runtime.log.info(L("panel.templateToggled", { id, state: enabled ? L("panel.templateStateEnabled") : L("panel.templateStateDisabled") }));
    return ok(req, { active: registry.activeId(), templates: registry.views() });
  });

  app.delete(apiBase + "/templates/:id", async (req: FastifyRequest, reply: FastifyReply) => {
    const id = String((req.params as Record<string, string>).id ?? "");
    const r = registry.remove(id);
    if (!r.ok) {
      const entry = registry.get(id);
      if (!entry) return fail(req, reply, "TEMPLATE_NOT_FOUND", 404);
      return fail(req, reply, entry.builtin ? "TEMPLATE_BUILTIN" : "TEMPLATE_IN_USE", 409, r.reason);
    }
    runtime.log.warn(L("panel.templateRemoved", { id }));
    return ok(req, { active: registry.activeId() });
  });

  /** 模板自述文件，给「这个模板是谁做的」提供出处 */
  app.get(apiBase + "/templates/:id/manifest", async (req: FastifyRequest, reply: FastifyReply) => {
    const id = String((req.params as Record<string, string>).id ?? "");
    const entry = registry.get(id);
    if (!entry) return fail(req, reply, "TEMPLATE_NOT_FOUND", 404);
    const file = path.join(entry.dir, "manifest.json");
    if (!fs.existsSync(file)) return ok(req, {});
    try {
      return ok(req, JSON.parse(fs.readFileSync(file, "utf8")) as unknown);
    } catch {
      return fail(req, reply, "BAD_JSON", 500, "manifest.json 不是合法 JSON");
    }
  });

  /**
   * 面板接口清单（OpenAPI 3.1）。
   *
   * 给写模板的人用：Swagger UI / Postman / 代码生成都能直接吃这个。
   * 面板里还有一页「API 文档」把同一份表按分组渲染出来。
   */
  app.get(apiBase + "/openapi.json", async (req: FastifyRequest) => {
    const proto = String(req.headers["x-forwarded-proto"] ?? req.protocol ?? "http");
    const host = String(req.headers["x-forwarded-host"] ?? req.headers.host ?? "localhost");
    return openApiDocument(proto + "://" + host, apiBase);
  });
}
