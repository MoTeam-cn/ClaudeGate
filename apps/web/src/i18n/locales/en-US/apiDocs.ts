/* English — apiDocs domain */
export default {
    "tryTitle": "Try it out",
    "trySend": "Send",
    "tryReset": "Reset",
    "tryPathHint": "Value",
    "tryBodyHint": "JSON body",
    "bodyInvalid": "Body is not valid JSON",
  
    "title": "Panel API",
    "intro": "Every panel REST endpoint lives here — use this table when writing a template, a script or CI. Paths follow the panel path: with the panel at /x9k2m/, the API is /x9k2m/api/… (the table below already includes the prefix). All routes except /api/hello and the login handshake (<PANEL_PATH>/api/session/challenge) require Authorization: Bearer <ticket> (issued on login, valid 2h, silently renewable). Responses share the envelope { code, data, msg, time, rid }.",
    "specUrl": "OpenAPI spec (feed it to Swagger UI / Postman)",
    "swaggerHint": "To use Swagger UI, point it at the URL below. This in-panel page is just a grouped rendering of the same spec — no external assets needed.",
    "params": "Parameters",
    "requestExample": "Request example",
    "responseExample": "Response example",
    "curl": "curl",
    "copy": "Copy",
    "copied": "Copied",
    "endpoints": "{n} endpoints"
};
