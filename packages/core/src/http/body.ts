import type { IncomingMessage } from "node:http";

/** 请求体超过 MAX_BODY_BYTES。单独一个类，dispatch 才能把它和内部错误分开（回 413 而不是 500）。 */
export class BodyTooLargeError extends Error {
  readonly limit: number;
  constructor(limit: number) {
    super("request body too large");
    this.name = "BodyTooLargeError";
    this.limit = limit;
  }
}

export function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let over = false;

    function onData(c: Buffer): void {
      size += c.length;
      if (over) {
        /*
         * 已经超限：继续把剩下的读完再 reject。
         * 不能一边 reject 一边 respond —— 响应一发 socket 就断，客户端还在写 body，
         * 只会看到 ECONNRESET / socket hang up，拿不到 413（实测 8MB 打 1MB 上限就是这样）。
         * 超过 2 倍上限还不停就断掉，防止无休止地读。
         */
        if (size > limit * 2) {
          cleanup();
          reject(new BodyTooLargeError(limit));
          req.destroy();
        }
        return;
      }
      if (size > limit) {
        over = true;
        chunks.length = 0; /* 已经确定要拒了，别再占着内存 */
        return;
      }
      chunks.push(c);
    }
    function onEnd(): void {
      cleanup();
      if (over) reject(new BodyTooLargeError(limit));
      else resolve(Buffer.concat(chunks));
    }
    function onError(err: Error): void {
      cleanup();
      reject(err);
    }
    function cleanup(): void {
      req.off("data", onData);
      req.off("end", onEnd);
      req.off("error", onError);
    }

    req.on("data", onData);
    req.on("end", onEnd);
    req.on("error", onError);
  });
}

export async function readJson(req: IncomingMessage, limit: number): Promise<unknown> {
  const buf = await readBody(req, limit);
  const text = buf.toString("utf8");
  if (!text.trim()) return {};
  return JSON.parse(text) as unknown;
}

export async function readForm(req: IncomingMessage, limit: number): Promise<URLSearchParams> {
  const buf = await readBody(req, limit);
  return new URLSearchParams(buf.toString("utf8"));
}
