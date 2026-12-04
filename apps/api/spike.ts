/**
 * Phase 0 · Fastify-on-Bun 验证工程
 *
 * 只回答四个问题，过了才动主仓：
 *   Q1 Fastify 能不能在 Bun 上起来（本机没 Bun，靠 CI 的 bun job）
 *   Q2 reply.hijack() 能不能拿回原始 res 做**真流式**（SSE，不许缓冲）
 *   Q3 现有 (req, res) 形状的处理器能不能原样挂进来（这是 A 方案的地基）
 *   Q4 大 body（10MB）会不会被 Fastify 的解析器吃掉
 *
 * Q4 是最容易踩的坑：Fastify 在**进处理器之前**就跑内容类型解析，
 * 默认解析器会把请求体整个吃进内存，hijack 之后 legacy 处理器就什么都收不到了。
 * 所以这里注册了一个不消费的 * 解析器，把原始流原样留下。
 *
 * 运行：node --experimental-strip-types spike.ts  或  bun spike.ts
 * 退出码非 0 表示不通过。
 */
import http from "node:http";
import Fastify from "fastify";

let pass = 0;
let fail = 0;
const failures: string[] = [];
function ok(name: string, cond: boolean, detail?: string): void {
  if (cond) {
    pass++;
    console.log("  PASS  " + name);
  } else {
    fail++;
    const line = name + (detail ? " :: " + detail : "");
    failures.push(line);
    console.log("  FAIL  " + line);
  }
}

const RUNTIME = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined" ? "bun" : "node";
console.log("\n=== 运行时：" + RUNTIME + " ===");

const app = Fastify({
  logger: false,
  /* 大 prompt 是常态，别在框架层设死 */
  bodyLimit: 64 * 1024 * 1024
});

/*
 * ===== 这一段是整个 A 方案的成败点，实测踩出来的 =====
 *
 * Fastify 在**进处理器之前**就跑内容类型解析。只注册一个 "*" 解析器是不够的 ——
 * 内置的 application/json 解析器比 "*" 更具体、优先级更高，照样会先把 body 读走，
 * 于是 legacy 处理器拿到空 body；更糟的是它还会做 JSON 校验，
 * 非 JSON 的 body 直接回 400 FST_ERR_CTP_INVALID_JSON_BODY（实测确认）。
 *
 * 所以必须：
 *   1. removeAllContentTypeParsers()  —— 先把内置的全摘掉
 *   2. addContentTypeParser("*")      —— 统一交回原始流，一个字节都不消费
 *
 * 摘掉之后 5 字节、合法 JSON、10MB 三种 body 都能原样到 legacy 手里。
 */
app.removeAllContentTypeParsers();
app.addContentTypeParser("*", (_req, payload, done) => {
  done(null, payload);
});

/* ---------- 1. 普通 JSON ---------- */
app.get("/healthz", async () => ({ ok: true, runtime: RUNTIME }));

/* ---------- 2. hijack 真流式（模拟 /v1/messages 的 SSE） ---------- */
app.get("/stream", (_req, reply) => {
  reply.hijack();
  const res = reply.raw;
  res.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache",
    connection: "keep-alive"
  });
  let n = 0;
  const timer = setInterval(() => {
    res.write("data: chunk" + n + "\n\n");
    n++;
    if (n >= 5) {
      clearInterval(timer);
      res.end();
    }
  }, 100);
});

/* ---------- 3. 现有 (req,res) 处理器原样挂进来 ---------- */
/** 形状与 src/server/dispatch.ts 的 dispatch 完全一致 */
function legacyDispatch(req: http.IncomingMessage, res: http.ServerResponse): void {
  const chunks: Buffer[] = [];
  req.on("data", (c: Buffer) => chunks.push(c));
  req.on("end", () => {
    const body = Buffer.concat(chunks);
    res.writeHead(200, {
      "content-type": "application/json",
      /* 自定义头必须原样出去，Fastify 不许插手 */
      "x-legacy": "yes"
    });
    res.end(
      JSON.stringify({
        method: req.method,
        url: req.url,
        bytes: body.length,
        headerSeen: req.headers["x-probe"] ?? null
      })
    );
  });
}

/* 通配：数据面就是靠这条把所有 /v1/* 交给老处理器 */
app.all("/legacy/*", (req, reply) => {
  reply.hijack();
  legacyDispatch(req.raw, reply.raw);
});

/* ---------- 4. 并发下的流式（验多路不串） ---------- */
app.get("/stream/:id", (_req, reply) => {
  reply.hijack();
  const res = reply.raw;
  res.writeHead(200, { "content-type": "text/plain" });
  res.write("a");
  setTimeout(() => {
    res.write("b");
    res.end("c");
  }, 50);
});

/* ================= 启动并自测 ================= */
await app.listen({ port: 0, host: "127.0.0.1" });
const addr = app.server.address();
const port = typeof addr === "object" && addr ? addr.port : 0;
console.log("  监听 127.0.0.1:" + port);

function fetchRaw(path: string, opts: { method?: string; body?: Buffer; headers?: Record<string, string> } = {}): Promise<{
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
  firstByteMs: number;
  chunks: number;
  socketReused: boolean;
}> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path,
        method: opts.method ?? "GET",
        headers: opts.headers ?? {},
        agent: keepAliveAgent
      },
      (res) => {
        const chunks: Buffer[] = [];
        let firstByteMs = 0;
        let parts = 0;
        res.on("data", (c: Buffer) => {
          if (firstByteMs === 0) firstByteMs = Date.now() - started;
          parts++;
          chunks.push(c);
        });
        res.on("end", () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
            firstByteMs,
            chunks: parts,
            socketReused: (req as unknown as { reusedSocket?: boolean }).reusedSocket === true
          });
        });
      }
    );
    req.on("error", reject);
    if (opts.body) req.end(opts.body);
    else req.end();
  });
}

const keepAliveAgent = new http.Agent({ keepAlive: true, maxSockets: 8 });

console.log("\n--- Q1 基本服务 ---");
const health = await fetchRaw("/healthz");
ok("200", health.status === 200, "got=" + health.status);
ok("回 JSON", health.body.toString().includes("\"ok\":true"), health.body.toString().slice(0, 80));

console.log("\n--- Q2 hijack 真流式 ---");
const stream = await fetchRaw("/stream");
const streamText = stream.body.toString();
ok("200", stream.status === 200, "got=" + stream.status);
ok("content-type 原样保留", String(stream.headers["content-type"] ?? "").includes("text/event-stream"),
  "got=" + String(stream.headers["content-type"]));
ok("5 段全部到达", (streamText.match(/data: chunk/g) ?? []).length === 5, "got=" + (streamText.match(/data: chunk/g) ?? []).length);
ok("首字节 < 1s（真流式，没被缓冲）", stream.firstByteMs > 0 && stream.firstByteMs < 1000, "firstByteMs=" + stream.firstByteMs);
ok("是分段到达而不是一次性", stream.chunks >= 3, "chunks=" + stream.chunks);

console.log("\n--- Q3 legacy (req,res) 桥接 ---");
const small = await fetchRaw("/legacy/v1/messages", {
  method: "POST",
  body: Buffer.from("hello"),
  headers: { "content-type": "application/json", "x-probe": "ping" }
});
ok("200", small.status === 200, "got=" + small.status);
ok("自定义响应头原样出去", small.headers["x-legacy"] === "yes", "got=" + String(small.headers["x-legacy"]));
const smallJson = JSON.parse(small.body.toString()) as { bytes: number; url: string; headerSeen: string | null };
ok("路径原样传到 legacy", smallJson.url === "/legacy/v1/messages", "got=" + smallJson.url);
ok("请求头原样传到 legacy", smallJson.headerSeen === "ping", "got=" + String(smallJson.headerSeen));
ok("body 拿到了", smallJson.bytes === 5, "got=" + smallJson.bytes);

console.log("\n--- Q4 大 body 10MB ---");
const big = Buffer.alloc(10 * 1024 * 1024, 0x61);
const bigRes = await fetchRaw("/legacy/v1/messages", {
  method: "POST",
  body: big,
  headers: { "content-type": "application/json", "content-length": String(big.length) }
});
const bigJson = JSON.parse(bigRes.body.toString()) as { bytes: number };
ok("10MB 完整到达 legacy", bigJson.bytes === big.length, "expected=" + big.length + " got=" + bigJson.bytes);

console.log("\n--- Q5 keep-alive 复用 ---");
await fetchRaw("/healthz");
const ka = await fetchRaw("/healthz");
ok("第二个请求复用了连接", ka.socketReused === true);

console.log("\n--- Q6 并发流式不串流 ---");
const many = await Promise.all([1, 2, 3, 4, 5, 6].map((i) => fetchRaw("/stream/" + i)));
ok("6 路并发都拿到 abc", many.every((r) => r.body.toString() === "abc"),
  many.map((r) => r.body.toString()).join("|"));

console.log("\n--- Q7 响应头没有被 Fastify 加料 ---");
const clean = await fetchRaw("/legacy/x", { method: "POST", body: Buffer.from("x") });
const extra = Object.keys(clean.headers).filter((h) => h.startsWith("x-") && h !== "x-legacy");
ok("hijack 之后 Fastify 没加自有 x-* 头", extra.length === 0, "extra=" + extra.join(","));

keepAliveAgent.destroy();
await app.close();

console.log("\n" + (fail === 0 ? "全部通过（" + RUNTIME + "）" : "有失败（" + RUNTIME + "）"));
console.log("PASS " + pass + "   FAIL " + fail);
if (fail) {
  console.log("\n失败明细：");
  for (const f of failures) console.log("  - " + f);
}
process.exit(fail ? 1 : 0);
