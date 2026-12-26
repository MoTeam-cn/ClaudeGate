import { Readable } from "node:stream";

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

/**
 * 管理接口的 body 缓存。
 *
 * 请求签名覆盖请求体（防「签名对、body 被换掉」），可 onRequest 阶段 body 还没到，
 * 处理器又是直接从 req.raw 读流。所以在 preParsing 这里接住：读成 Buffer 存一份，
 * 再把内容原样包成新流交下去 —— 下游行为完全不变。
 *
 * 只对 /api/* 做：那是管理接口，body 都是小 JSON。转发面 /v1/* 一个字节都不碰
 * （那边可能有几十 MB 的 prompt，缓冲会毁掉流式与内存）。
 */
export function installBodyCache(app: FastifyInstance, apiBase: string): void {
  app.addHook("preParsing", async (req: FastifyRequest, _reply: FastifyReply, payload) => {
    const path = (req.raw.url ?? "").split("?")[0] ?? "";
    if (!path.startsWith(apiBase + "/")) return payload;
    const chunks: Buffer[] = [];
    try {
      for await (const chunk of payload) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
      }
    } catch {
      /* 读失败当作空 body，交给签名那一层去报错 */
    }
    const buf = Buffer.concat(chunks);
    (req as FastifyRequest & { rawBody?: Buffer }).rawBody = buf;
    return Readable.from(buf) as typeof payload;
  });
}
