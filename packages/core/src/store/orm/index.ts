import type { RawSource } from "#core/store/orm/types";
import type { TableModel } from "#core/store/schema/types";
import { MODELS } from "#core/store/schema/models";
import { metaOf } from "#core/store/orm/types";
import { table, type QueryBuilder } from "#core/store/orm/builder";

export { gt, gte, inList, isNull, like, lt, lte, ne, notNull, type Op, type WhereInput, type WhereValue } from "#core/store/orm/types";
export type { QueryBuilder } from "#core/store/orm/builder";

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

/**
 * 把一组操作包进一个事务。
 *
 * BEGIN / COMMIT 这类控制语句不属于查询，ORM 不该把它们抽象成链式调用；
 * 但业务代码也不该自己拼事务语句 —— 所以收在这里，一处实现。
 */
export function transaction<T>(src: RawSource, fn: () => T): T {
  const raw = "raw" in src ? (src as { raw: RawSource["raw"] }).raw : src;
  raw.exec("BEGIN");
  try {
    const out = fn();
    raw.exec("COMMIT");
    return out;
  } catch (err) {
    try {
      raw.exec("ROLLBACK");
    } catch {
      /* 回滚失败也没别的办法，原始错误更重要 */
    }
    throw err;
  }
}
