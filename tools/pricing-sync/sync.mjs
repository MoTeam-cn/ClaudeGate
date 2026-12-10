/**
 * CI 入口：抓官方定价页 → 解析 → 校验 → 写 pricing/latest.json。
 *
 * 只在 GitHub Actions 里跑（runner 在境外，能直连）。本地跑也可以，需要能访问
 * platform.claude.com —— 国内直连会被区域限制，要设 HTTPS_PROXY。
 *
 * 任何一步失败都 exit 1 且**不写文件** —— 旧价格继续有效，CI 红给你看。
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

import { parsePricing, validate } from "./parse.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../..");
const outFile = path.join(repo, "pricing", "latest.json");
const histDir = path.join(repo, "pricing", "history");
const URL_SRC = "https://platform.claude.com/docs/en/about-claude/pricing";

function readPrev() {
  try {
    return JSON.parse(fs.readFileSync(outFile, "utf8"));
  } catch {
    return null;
  }
}

async function main() {
  const proxy = process.env.HTTPS_PROXY || process.env.https_proxy;
  const res = await fetch(URL_SRC, {
    headers: {
      /* 官方文档站对默认 UA 会给一个精简页；带一个普通浏览器 UA 拿到完整表格 */
      "user-agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
      accept: "text/html"
    }
  });
  if (!res.ok) throw new Error("抓取失败：HTTP " + res.status);
  const html = await res.text();
  if (html.length < 50_000) throw new Error("页面过短（" + html.length + " 字节），可能被重定向到错误页");

  const { models, warnings, skipped } = parsePricing(html);
  /*
   * 先把「抓到了什么、解析出多少」打在一行里。
   * 以前出问题时要靠警告条数猜，而警告里混着大量导航/示例文本的噪音 ——
   * 看到一堆「只读到 0 个价格」根本分不清是真坏还是页面变热闹了。
   */
  const hashFull = crypto.createHash("sha256").update(html).digest("hex");
  const hash = hashFull.slice(0, 12);
  console.log("抓取 " + html.length + " 字节，内容指纹 " + hash);
  console.log("解析出 " + models.length + " 个模型，忽略 " + skipped + " 处疑似模型名（无完整价格）");
  for (const w of warnings) console.log("警告：" + w);

  const table = {
    schema: 1,
    asOf: new Date().toISOString(),
    sourceUrl: URL_SRC,
    sourceHash: "sha256:" + hashFull,
    models
  };

  const prev = readPrev();
  const bad = validate(table, prev);
  if (bad) throw new Error("校验不通过：" + bad);

  /* 价格没变就不写 —— 免得每天一条空提交 */
  if (prev && JSON.stringify(prev.models) === JSON.stringify(table.models)) {
    console.log("价格没有变化，跳过写入" + (proxy ? "（走了代理 " + proxy + "）" : ""));
    return;
  }

  fs.mkdirSync(histDir, { recursive: true });
  fs.writeFileSync(outFile, JSON.stringify(table, null, 2) + "\n");
  const day = table.asOf.slice(0, 10);
  fs.writeFileSync(path.join(histDir, day + ".json"), JSON.stringify(table, null, 2) + "\n");
  console.log("写入 " + models.length + " 个模型 → pricing/latest.json（" + day + "）");
}

main().catch((e) => {
  console.error("pricing-sync 失败：" + (e instanceof Error ? e.message : String(e)));
  process.exit(1);
});
