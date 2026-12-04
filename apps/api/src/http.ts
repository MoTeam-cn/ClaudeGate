import { readJson } from "@claudegate/core/src/http/body.ts";
import type { FastifyRequest } from "fastify";

/**
 * 读 JSON 请求体。
 *
 * 数据面要求「框架不许消费 body」（见 app.ts 的 removeAllContentTypeParsers），
 * 所以 Fastify 的 req.body 拿到的是**原始流**，不是解析好的对象。
 * 控制台自己那几个需要 body 的接口（登录、以及 core 的管理处理器）都从这里取。
 *
 * 注意只能读一次：流读过就空了，读第二遍会拿到 {}。
 */
export async function readJsonBody(req: FastifyRequest, limit = 1024 * 1024): Promise<Record<string, unknown>> {
  const raw = req.raw as unknown as { readableEnded?: boolean };
  if (raw.readableEnded) return {};
  const v = await readJson(req.raw, limit);
  if (!v || typeof v !== "object" || Array.isArray(v)) return {};
  return v as Record<string, unknown>;
}
