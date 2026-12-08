import type { RawSource } from "./types.ts";
import type { TableModel } from "../schema/types.ts";
import { MODELS } from "../schema/models.ts";
import { metaOf } from "./types.ts";
import { table, type QueryBuilder } from "./builder.ts";

export { gt, gte, inList, isNull, like, lt, lte, ne, notNull, type Op, type WhereInput, type WhereValue } from "./types.ts";
export type { QueryBuilder } from "./builder.ts";

const byName = new Map(MODELS.map((m) => [m.name, m] as const));

/**
 * 按表名取一个查询构建器（列名从模型校验）。
 *
 *   const accounts = dbTable<AccountRow>(db, "accounts");
 *   accounts.where({ status: "active" }).find();
 */
export function dbTable<T extends Record<string, unknown>>(src: RawSource, name: string): QueryBuilder<T> {
  const model = byName.get(name);
  if (!model) throw new Error("模型里没有表 " + name);
  return table<T>(src, metaOf(model));
}

/** 自定义模型（测试或未来拆库时用）：传入自己的 TableModel 即可 */
export function dbTableOf<T extends Record<string, unknown>>(src: RawSource, model: TableModel): QueryBuilder<T> {
  return table<T>(src, metaOf(model));
}
