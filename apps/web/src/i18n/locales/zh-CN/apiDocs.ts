/* 简体中文 —— apiDocs 域 */
export default {
    "tryTitle": "试一试",
    "trySend": "发送",
    "tryReset": "重置",
    "tryPathHint": "填参数值",
    "tryBodyHint": "JSON 请求体",
    "bodyInvalid": "请求体不是合法 JSON",
  
    "title": "面板接口",
    "intro": "面板的所有 REST 接口都在这里，写模板、写脚本、接 CI 都按这份表来。地址跟着面板路径走：面板是 /x9k2m/，API 就是 /x9k2m/api/…（下表已带前缀）。除 /api/hello 与登录握手（<PANEL_PATH>/api/session/challenge）外都要带 Authorization: Bearer <票据>（登录后拿，2 小时有效，可静默续期）。响应统一是 { code, data, msg, time, rid }。",
    "specUrl": "OpenAPI 规范（可直接喂给 Swagger UI / Postman）",
    "swaggerHint": "想用 Swagger UI：把它指向下面这个地址即可。面板内这页只是同一份规范的按组渲染，不依赖任何外网资源。",
    "params": "参数",
    "requestExample": "请求示例",
    "responseExample": "响应示例",
    "curl": "curl",
    "copy": "复制",
    "copied": "已复制",
    "endpoints": "共 {n} 个接口"
};
