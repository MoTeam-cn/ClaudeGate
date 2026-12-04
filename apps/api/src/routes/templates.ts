import fs from "node:fs";
import path from "node:path";

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import type { TemplateRegistry } from "../templates/registry.ts";
import type { GatewayRuntime } from "@claudegate/core/src/server.ts";

/**
 * 模板管理接口。
 *
 * 读：有哪些模板、各自来源与版本、当前用哪个
 * 写：切换、注销
 *
 * 「注册」不需要上传接口 —— 模板就是一个目录。把一个打好包的产物丢进
 * DATA_DIR/templates/<id>/ 就算注册了，列表下次请求就看得见（热扫描）。
 * 这样用户既能用镜像自带的，也能自己换一套完全不同的前端（不必是 Vue）。
 */
export function registerTemplateRoutes(
  app: FastifyInstance,
  runtime: GatewayRuntime,
  registry: TemplateRegistry
): void {
  app.get("/api/templates", async () => ({
    ok: true,
    data: {
      active: registry.activeId(),
      userDir: registry.userDir(),
      templates: registry.views()
    }
  }));

  app.post("/api/templates/:id/activate", async (req: FastifyRequest, reply: FastifyReply) => {
    const id = String((req.params as Record<string, string>).id ?? "");
    if (!registry.activate(id)) {
      return reply.code(404).send({ error: { message: "模板不存在或产物缺失", code: "not_found" } });
    }
    runtime.log.info("template activated: " + id);
    return {
      ok: true,
      data: { active: registry.activeId(), reload: "/panel/t/" + registry.activeId() + "/" }
    };
  });

  app.delete("/api/templates/:id", async (req: FastifyRequest, reply: FastifyReply) => {
    const id = String((req.params as Record<string, string>).id ?? "");
    const r = registry.remove(id);
    if (!r.ok) {
      return reply.code(400).send({ error: { message: r.reason ?? "删除失败", code: "cannot_remove" } });
    }
    runtime.log.warn("template removed: " + id);
    return { ok: true, data: { active: registry.activeId() } };
  });

  /** 模板自述文件，给「这个模板是谁做的」提供出处 */
  app.get("/api/templates/:id/manifest", async (req: FastifyRequest, reply: FastifyReply) => {
    const id = String((req.params as Record<string, string>).id ?? "");
    const entry = registry.get(id);
    if (!entry) return reply.code(404).send({ error: { message: "模板不存在", code: "not_found" } });
    const file = path.join(entry.dir, "manifest.json");
    if (!fs.existsSync(file)) return { ok: true, data: {} };
    try {
      return { ok: true, data: JSON.parse(fs.readFileSync(file, "utf8")) as unknown };
    } catch {
      return reply.code(500).send({ error: { message: "manifest.json 不是合法 JSON", code: "bad_manifest" } });
    }
  });
}
