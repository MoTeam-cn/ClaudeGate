/* 简体中文 —— db 域 */
export default {
    "freshWarn": "这是一个全新的空数据库（{dir} 下没有旧库）。如果你是从旧版本升级，说明 volume 没挂到这里 —— 用 docker inspect 看一下 Mounts，把旧 volume 挂到该目录再启动。",
  
    "tables": "表与视图",
    "editor": "SQL",
    "run": "执行",
    "runHint": "一次只执行一条语句；Ctrl / ⌘ + Enter 也能执行",
    "result": "结果",
    "empty": "点左边一张表，或者自己写一条 SQL",
    "meta": "{n} 行 · {ms} ms",
    "truncated": "已截断",
    "affected": "影响 {n} 行",
    "masked": "已脱敏",
    "readonly": "只读",
    "writable": "可写",
    "confirmTitle": "确认执行写操作",
    "confirmHint": "这条语句会改数据，执行后不可撤销。确认语句没问题再点下面的按钮。",
    "confirmRun": "确认执行"
};
