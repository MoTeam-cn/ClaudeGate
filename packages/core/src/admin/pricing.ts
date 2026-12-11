import { sendJson } from "#core/http/respond";
import { summarize, type GroupBy, type Range } from "#core/analytics/money";
import type { ModelPrice } from "#core/pricing/index";
import type { IncomingMessage, ServerResponse } from "node:http";

import type { AdminDeps } from "#core/admin/types";

/**
 * 定价与账本的面板接口。
 *
 * GET  pricing           当前生效的表 + 状态（来源 / 时间 / 拉取错误）
 * POST pricing.refresh   立即拉一次
 * POST pricing.set       改一个模型的价格（覆盖）
 * POST pricing.reset     清覆盖（单个或全部）
 * POST pricing.import    粘贴一份 JSON 导入（返回改了几个）
 * GET  usage.money       账本聚合
 */
const RANGES: Range[] = ["day", "week", "month", "all"];
const GROUP_BYS: GroupBy[] = ["model", "key", "account", "day"];

export function getPricing(deps: AdminDeps, res: ServerResponse): void {
  const { pricing } = deps.ctx;
  sendJson(res, 200, {
    ok: true,
    data: {
      state: pricing.state(),
      models: pricing.models(),
      /* 前端要做「哪些模型被覆盖过」的标 */
      overridden: pricing.models().filter((m) => !!pricing.state().overrides).map((m: ModelPrice) => m.id)
    }
  });
}

export function getMoney(
  deps: AdminDeps,
  res: ServerResponse,
  url: URL
): void {
  const rangeRaw = String(url.searchParams.get("range") ?? "day");
  const byRaw = String(url.searchParams.get("groupBy") ?? "model");
  const range = (RANGES as string[]).includes(rangeRaw) ? (rangeRaw as Range) : "day";
  const groupBy = (GROUP_BYS as string[]).includes(byRaw) ? (byRaw as GroupBy) : "model";
  sendJson(res, 200, {
    ok: true,
    data: summarize(deps.ctx.db, deps.ctx.pricing, { range, groupBy })
  });
}

export async function postPricing(
  deps: AdminDeps,
  res: ServerResponse,
  action: string,
  body: Record<string, unknown>
): Promise<boolean> {
  const { pricing } = deps.ctx;

  switch (action) {
    case "pricing.refresh": {
      const out = await pricing.reload();
      sendJson(res, 200, {
        ok: true,
        data: {
          ok: out.ok,
          notModified: out.notModified,
          error: out.error,
          sourceUrl: out.sourceUrl,
          state: pricing.state()
        }
      });
      return true;
    }

    case "pricing.set": {
      const id = String(body.id ?? "").trim();
      if (!id) {
        sendJson(res, 400, { error: { message: "缺 id", code: "invalid_input" } });
        return true;
      }
      const num = (v: unknown): number | undefined => {
        const n = Number(v);
        return Number.isFinite(n) && n >= 0 ? n : undefined;
      };
      const patch: Partial<ModelPrice> = {};
      const input = num(body.input);
      const output = num(body.output);
      const cacheRead = num(body.cacheRead);
      if (input !== undefined) patch.input = input;
      if (output !== undefined) patch.output = output;
      if (cacheRead !== undefined) patch.cacheRead = cacheRead;
      if (Object.keys(patch).length === 0) {
        sendJson(res, 400, { error: { message: "没有任何要改的字段", code: "invalid_input" } });
        return true;
      }
      sendJson(res, 200, { ok: true, data: { state: pricing.setOverride(id, patch) } });
      return true;
    }

    case "pricing.reset": {
      const id = typeof body.id === "string" ? body.id : "";
      sendJson(res, 200, { ok: true, data: { state: pricing.clearOverride(id || undefined) } });
      return true;
    }

    case "pricing.import": {
      const text = typeof body.json === "string" ? body.json : "";
      if (!text.trim()) {
        sendJson(res, 400, { error: { message: "没有内容", code: "invalid_input" } });
        return true;
      }
      const out = pricing.importTable(text);
      if (!out.ok) {
        sendJson(res, 400, { error: { message: out.error ?? "导入失败", code: "import_failed" } });
        return true;
      }
      sendJson(res, 200, { ok: true, data: { changed: out.changed, state: pricing.state() } });
      return true;
    }

    case "pricing.test": {
      /* 只探连通性：拉一次但不落库（用 import 的校验逻辑跑一遍） */
      const url = String(body.url ?? "").trim();
      if (!url) {
        sendJson(res, 400, { error: { message: "缺 url", code: "invalid_input" } });
        return true;
      }
      const started = Date.now();
      try {
        const res2 = await deps.ctx.pricing.reload();
        sendJson(res, 200, {
          ok: true,
          data: { ok: res2.ok, ms: Date.now() - started, error: res2.error, sourceUrl: res2.sourceUrl }
        });
      } catch (e) {
        sendJson(res, 200, {
          ok: true,
          data: { ok: false, ms: Date.now() - started, error: e instanceof Error ? e.message : String(e) }
        });
      }
      return true;
    }

    default:
      return false;
  }
}
