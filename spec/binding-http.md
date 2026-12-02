# ATIP 2: HTTP Binding (`atip/2`)

Status: **2.0.0-draft**, 2026-12-01. Normative binding for the HTTP transport of `spec/core.md`.

Contents: 1 Scope and mapping summary · 2 Routes, methods and request framing · 3 Response framing, step rendering,
caching and exchanges · 4 Outcome, HTTP status mapping and request processing order · 5 Discovery and derived OpenAPI
3.2.1 · 6 Streams over Server-Sent Events · 7 Accepted work and monitors · 8 Conformance and checker verification.

---

## 1. Scope and mapping summary

1.1. **Purpose.** This document specifies how an `atip/2` tool exposes operations over HTTP (RFC 9110, RFC 9111,
RFC 10008): how `{collection}.{verb}` declarations fold mechanically into resource routes and HTTP methods (`GET`,
`QUERY`, `POST`, `PATCH`, `DELETE`) under `{base}/{surface}`, how arguments travel across the path, URL query
parameters, the `Idempotency-Key` header and the JSON request body and are reassembled into the core input document, how
success responses carry the envelope as `application/json` and failure responses carry it inside an RFC 9457
`application/problem+json` object, how outcomes map to HTTP status codes and headers, how streams travel as Server-Sent
Events (SSE), and how an OpenAPI 3.2.1 document is derived mechanically from the `schema` catalog.

1.2. **Summary of HTTP mappings.**

| Aspect | Core (`spec/core.md`) | HTTP binding | Section |
|---|---|---|---|
| Surface prefix | `tree.surface` (`"v1"`) | `{base}/{surface}` (`/v1`); `meta.contract` and `meta.contractVersion` never appear in the URL | ATIP-0037 1 |
| Standard verbs on collection `c` | `c.list`, `c.get`, `c.create`, `c.update`, `c.delete` | `GET` or `QUERY /{surface}/c`; `GET` or `QUERY /{surface}/c/{id}`; `POST /{surface}/c`; `PATCH /{surface}/c/{id}`; `DELETE /{surface}/c/{id}` | ATIP-0037 1, 2 |
| Action `c.verb`; root `verb` | `on: "collection"` or `"item"`, `effect`; root `verb` | `GET`/`QUERY` (`read`) or `POST` (`write`/`destructive`) on `/{surface}/c/{verb}`, `/{surface}/c/{id}/{verb}`, or `/{surface}/{verb}` | ATIP-0037 1, 2 |
| Target `id` (`on: "item"`) and `parent` | Reserved arguments `id`, `parent` | URL path segments (`/{surface}/{parent_collection}/{parent}/c/{id}`) | ATIP-0037 1, 3 |
| Control arguments | `limit`, `cursor`, `all`, `fields`, `commit`, `planDigest` | URL query parameters (`?limit=50&fields=name,profile.name`) | ATIP-0037 3 |
| `idempotencyKey` | Reserved argument `idempotencyKey` | Request header `Idempotency-Key` as an RFC 9651 Structured Field String (`"k-7"`) | ATIP-0037 3; 3.4 |
| All other arguments (`where`, `sort`, `include`, operation arguments, `create` `id`) | Members of the input document | UTF-8 JSON object request body (`Content-Type: application/json`) on `QUERY`, `POST`, `PATCH` | ATIP-0037 3 |
| Success response | `{ok: true, data, meta}` | `200 OK` (`201 Created` with `Location` on `create`; `202 Accepted` with `Location` on `async` start), `Content-Type: application/json`, compact envelope body | ATIP-0014 1.1, 3 |
| Failure response | `{ok: false, error, data?, meta}` | Deterministic 4xx/5xx status (ATIP-0014 Table T3), `Content-Type: application/problem+json`, RFC 9457 object (`type`, `title`, `status`, `detail`) carrying `ok`, `error`, `data?`, `meta` | ATIP-0015 1.1, ATIP-0014 3 |
| Stream | `start`, `event`, `end` items | HTTP `200 OK`, `Content-Type: text/event-stream` (`event: start\|event\|end`, `data: <JSON>`) | 6 |
| Step `{operation, arguments}` | Transport-free step in `meta.next` | Folded from the catalog tree into method, path, URL query parameters, `Idempotency-Key` and JSON body | ATIP-0037 4 |
| Discovery | `schema`, `skills.list`, `skills.get` | `GET`/`QUERY /{surface}/schema`, `GET /{surface}/schema/errors/{CODE}`, `GET /{surface}/skills`, `GET`/`QUERY /{surface}/skills/{id}`, derived `GET /{surface}/openapi.json`, and `/.well-known/api-catalog` (SHOULD) | 5 |

## 2. Routes, methods and request framing

### 2.1. Surface prefix, routes and path resolution

Moved to `ATIP-0037` 1.

### 2.2. `GET` or `QUERY` for `read` operations

Moved to `ATIP-0037` 2.

### 2.3. Where each argument travels

Moved to `ATIP-0037` 3.

2.3.4. Moved to `ATIP-0017` 1.1.

## 3. Response framing, step rendering, caching and exchanges

### 3.1. Success and failure response bodies

3.1.1. Moved to `ATIP-0014` 1.1.

3.1.2. Moved to `ATIP-0015` 1.1.

### 3.2. Standard verbs, preview and commit, paging and field selection

Moved to `ATIP-0014` 2.

### 3.3. Rendering a step `{operation, arguments}` to an HTTP request

Moved to `ATIP-0037` 4.

### 3.4. Idempotency keys (`Idempotency-Key` header)

3.4.1. On HTTP, the reserved argument `idempotencyKey` (`spec/core.md` 7.4) travels exclusively in the request header
`Idempotency-Key` on `POST`, `PATCH` and `DELETE` requests, formatted as an RFC 9651 Structured Field String
(`Idempotency-Key: "8e03978e-40d5-43e8-bc93-6894a57f9324"`).

3.4.2. If `Idempotency-Key` is present on a `POST`, `PATCH` or `DELETE` request:

- If the header field value is not a valid RFC 9651 Structured Field String (for example, unquoted text, a list, or
  invalid escaping), the server refuses at framing (ATIP-0038 Table T10 step 8) with HTTP `400 Bad Request`, `INPUT_INVALID`,
  reason `SYNTAX`, `field` `"/idempotencyKey"`.
- Once parsed to its string value, the value is placed into the input document as `"idempotencyKey"`. If the operation
  does not declare `idempotencyKey`, it is refused at `Input` validation with HTTP `422 Unprocessable Content`,
  `INPUT_INVALID`, reason `UNKNOWN_ARGUMENT`, `field` `"/idempotencyKey"`. If the string value fails the domain
  `^[!-~]{1,255}$` (such as an empty string `""` or a string containing a space), it is refused with HTTP `422
  Unprocessable Content`, `INPUT_INVALID`, reason `INVALID_VALUE`, `field` `"/idempotencyKey"`.
- A key reused with a different argument payload is refused with HTTP `409 Conflict`, `IDEMPOTENCY_KEY_CONFLICT`,
  `field` `"/idempotencyKey"`.

3.4.3. Passing `Idempotency-Key` on a `GET` or `QUERY` request (which never declares `idempotencyKey`) is refused at
`Input` validation with HTTP `422 Unprocessable Content`, `INPUT_INVALID`, reason `UNKNOWN_ARGUMENT`, `field`
`"/idempotencyKey"` (unless the header value itself is not a valid Structured Field String, which fails earlier at
framing with `400`, reason `SYNTAX`).

### 3.5. Caching (`Cache-Control`, `ETag`, `304 Not Modified`)

Moved to `ATIP-0016` 1.

## 4. Outcome, HTTP status mapping and request processing order

### 4.1. Condition-to-status mapping

Moved to `ATIP-0014` 3.

### 4.2. Status and header semantics notes

Moved to `ATIP-0014` 4.

### 4.3. Request processing order

Moved to `ATIP-0038` 1, but for step 8 of its table, which stays here until its own specification takes it:

| Step | Fails when | HTTP status | `error.code` and `reason` | Additional headers / `error.field` |
|---|---|---|---|---|
| 8. `Idempotency-Key` syntax | An `Idempotency-Key` header is present and is not a valid RFC 9651 Structured Field String (3.4.2) | `400 Bad Request` | `INPUT_INVALID`, reason `SYNTAX` | `field` `"/idempotencyKey"` |

4.3.3. Moved to `ATIP-0017` 2.1.

4.3.4. Moved to `ATIP-0017` 2.2.

### 4.4. Bodies without a declared length

Moved to `ATIP-0038` 2.

## 5. Discovery and derived OpenAPI 3.2.1

### 5.1. Authoritative discovery (`schema`, `/schema/errors/{CODE}`, `skills.list`, `skills.get`, Table T11)

5.1.1. Moved to `ATIP-0025` 3.1.

5.1.2. At L2, `GET {base}/{surface}/skills` (and `QUERY` when body arguments are used) serves `skills.list`, and
`GET {base}/{surface}/skills/{id}` (or `QUERY {base}/{surface}/skills/{id}` with `{"full": true}`) serves `skills.get`
(`spec/core.md` 12.8).

5.1.3. Moved to `ATIP-0015` 2.1.

### 5.2. Derived OpenAPI 3.2.1 document (`GET {base}/{surface}/openapi.json`, Table T11)

5.2.1. At L1, the server MUST serve `GET {base}/{surface}/openapi.json` returning an OpenAPI 3.2.1
(`"openapi": "3.2.1"`) JSON document with `Content-Type: application/json` and the caching headers of ATIP-0016 1. The OpenAPI
document is a pure deterministic function of the HTTP `schema` catalog and error registry, in catalog order, and is
never hand-written:

1. **Top-level metadata (`info` and `x-atip`)**:
   - `openapi`: `"3.2.1"`.
   - `info.title`: the tool name (`meta.tool`).
   - `info.version`: the tool version (`meta.toolVersion`).
   - `info.description`: at L1, `"<tool> over HTTP: operations under /{surface}. The operation schema describes every
     collection, operation, argument and error."`; at L2, `"<tool> over HTTP: operations under /{surface}. The operation
     schema describes every collection, operation, argument and error; the guides are the operations skills.list and
     skills.get."` (`<tool>` is `meta.tool`, `{surface}` is `tree.surface`).
   - `info.x-atip`: `{"contract": "atip/2", "contractVersion": "<declared minor>", "surface": "<tree.surface>", "level":
     "<L1|L2>"}`.
2. **Paths (`paths`)**: For each operation in `tree.operations` in catalog order, fold its route `/{surface}/...` and
   method (`get`, `query`, `post`, `patch`, `delete`) by ATIP-0037 1.2 and 2.2:
   - A `read` operation that takes no body arguments (only `id`, `parent` and control arguments) emits a `get` operation
     object on its path item (`operationId: "<operation>"`).
   - A `read` operation that has a `required: true` body argument emits a `query` operation object on its path item
     (`operationId: "<operation>"`).
   - A `read` operation that accepts optional body arguments (such as `c.list` with `where`/`sort`/`include`, or
     `schema`) emits both `query` (`operationId: "<operation>"`, the operation's full form accepting every argument) and
     the bodiless `get` (`operationId: "<operation>.get"`; a verb cannot contain a dot, so the `.get` suffix cannot
     collide with any operation id, and no `$` appears in an `operationId`) on its path item.
   - A `write` or `destructive` operation emits its single `post`, `patch` or `delete` operation object
     (`operationId: "<operation>"`).
   - Each operation object carries `summary`, `description` (set to `effectNote` when present), `x-atip-effect`
     (`"read"`, `"write"`, `"destructive"`), and `x-atip-idempotency` (when `idempotency` is present).
   - **`parameters`**: ordered as path parameters first in path order (`parent`, then item `id`, when present in the
     route), then query parameters (`in: "query"`) for each of the six control arguments the operation accepts in the
     order of the control-argument table (`commit`, `planDigest`, `limit`, `cursor`, `all`, `fields`, ATIP-0019 4.1), then, on `post`, `patch` or `delete` operations that accept `idempotencyKey`, the header parameter
     (`in: "header"`, `name: "Idempotency-Key"`). Each parameter's `schema` is taken from `Input.properties`
     (`Input.properties.idempotencyKey` for `Idempotency-Key`), and every parameter object carries `required`
     explicitly: `true` on a path parameter, and the argument's `required` (`true` or `false`) on a query or header
     parameter.
   - **`requestBody`**: omitted on `get` and `delete`; present on `query`, `post` and `patch` as
     `{"required": true, "content": {"application/json": {"schema": <BodyInput>}}}`, where `<BodyInput>` is the
     operation's derived `Input` schema with the path (`id` on item operations, `parent`), query (the six control
     arguments) and header (`idempotencyKey`) properties removed from `properties` and `required`, and with any
     `#/schemas/<X>` references (such as `Where` and `Include`) rewritten to
     `"#/components/schemas/<operation>.<X>"`.
3. **Responses (`responses`)**:
   - **Success response**: status `"202"` when the operation declares `async` (7.1), `"201"` when the operation is
     `c.create` without `async` (ATIP-0014 2), and `"200"` otherwise. An operation whose success status is `"202"` or `"201"`
     and that can answer without doing its work, because it declares `dryRun` or its `effect` is `"destructive"` (a
     preview), lists `"200"` as well: a preview or a dry run accepts no work and creates nothing, so it answers `200`
     (ATIP-0014 Table T3). The members of `responses` have no order. Each success response carries the fixed `description` of Table T12:
     - For a `report` output: `"content": {"application/json": {"schema": {"type": "object", "required": ["ok", "data",
       "meta"], "properties": {"ok": {"const": true}, "data": <dataSchema>, "meta": <MetaFragment>}}}}`, where
       `<dataSchema>` is `{"$ref": "#/components/schemas/<operation>.<Name>"}` for a single report output or
       `{"oneOf": [...]}` for several report outputs.
     - For a `stream` output: status `"200"` with `"content": {"text/event-stream": {"itemSchema":
       {"$ref": "#/components/schemas/<operation>.StreamItem"}}}` (using OpenAPI 3.2.1's `itemSchema` on the media type
       object, where `<operation>.StreamItem` is the `oneOf` of `start`, `event` referencing
       `#/components/schemas/<operation>.<EventName>`, and `end` referencing
       `#/components/schemas/<operation>.<ResultName>`, with `<EventName>` and `<ResultName>` taken from the stream
       output's `eventRef` `"#/schemas/<EventName>"` and `schemaRef` `"#/schemas/<ResultName>"` in `operation.outputs`,
       ATIP-0022 5.3).
   - **Error responses**: one response entry for each HTTP status code that the operation's
     declared `errors` plus its implied core codes (ATIP-0022 5.2, excluding the CLI-only `INPUT_CONFLICT` and
     `BATCH_INCOMPLETE`) map to under ATIP-0014 Table T3 (ATIP-0014 3)—including `400` (framing and `OPERATION_REQUIRED`), `401`
     (`AUTHENTICATION_REQUIRED`), `404` (`OPERATION_NOT_FOUND`), `410` (when the operation has an `EXPIRED` code and item
     `id`), `413` (`INPUT_TOO_LARGE`), `415` (on `query`, `post` and `patch` methods), `422` (`INPUT_INVALID`, and any
     `FAILED` code with `verdict: true` or `UNVERIFIABLE`), `429` (when the operation has a `LIMITED` code), `500`
     (`INTERNAL`, `CORRUPT`, non-verdict `FAILED`, `INCOMPLETE`), `501` (`UNSUPPORTED`), `503` (`UNAVAILABLE`), and `504`
     (`TIMEOUT`)—each with the fixed `description` of Table T12 and
     `"content": {"application/problem+json": {"schema": {"$ref": "#/components/schemas/FailureProblem"}}}`.
4. **Status descriptions (Table T12).** The `description` of every response is fixed by its status:

   | Status | `description` |
   |---|---|
   | `200` | `Success` |
   | `201` | `Created` |
   | `202` | `Accepted: the work was started and is not done` |
   | `400` | `Refused: malformed request frame or missing prerequisite` |
   | `401` | `Refused: authentication is required` |
   | `403` | `Refused: the caller is not permitted` |
   | `404` | `Refused: a named object or route does not exist` |
   | `409` | `Refused: the request conflicts with the target's state or an earlier answer` |
   | `410` | `Refused: the target item has expired` |
   | `413` | `Refused: the request is too large or too complex` |
   | `415` | `Refused: the media type is not application/json` |
   | `422` | `Unprocessable: an argument value is invalid or a check verdict is negative` |
   | `429` | `Refused: rate or quota limit exceeded; repeat after Retry-After` |
   | `500` | `The operation failed, or the tool did` |
   | `501` | `Refused: not supported here` |
   | `503` | `Refused: unavailable now; repeat later` |
   | `504` | `The wait ran out of time` |

5. **Components (`components.schemas`)**: holds `FailureProblem`
   (`{"type": "object", "required": ["type", "title", "status", "detail", "ok", "error", "meta"], "properties": {"type":
   {"type": "string"}, "title": {"type": "string"}, "status": {"type": "integer"}, "detail": {"type": "string"},
   "instance": {"type": "string"}, "ok": {"const": false}, "error": <ErrorFragment>, "meta": <MetaFragment>}}`, where
   `<ErrorFragment>` requires `["code", "message", "retryable", "refused"]` and `<MetaFragment>` requires `["contract",
   "contractVersion", "schemaVersion", "tool", "toolVersion"]` with `contract: {"const": "atip/2"}`), followed by each
   operation's schemas from `schemas` (excluding `Input`, and including the schemas `Input` reaches such as `Where*` and
   `Include`) under the key `"<operation>.<Name>"`, with internal `#/schemas/<X>` references rewritten to
   `"#/components/schemas/<operation>.<X>"` and `required` removed from object cut nodes at and below the records (and
   included relation cut nodes) of any output declaring `fields` (ATIP-0030 5, ATIP-0032 2).

5.2.2. **Discovery routes.** `GET {base}/{surface}/openapi.json`, `GET {base}/{surface}/schema/errors/{CODE}` and
`GET /.well-known/api-catalog` answer `GET`, `HEAD` and `OPTIONS`; every other method answers `405` with
`Allow: GET, HEAD, OPTIONS`. ATIP-0038 Table T10 step 1 applies to the discovery routes as to every route (an invalid or expired
credential answers `401`), and step 3 applies where the deployment requires a caller for `schema`.

5.2.3. **Well-known API catalog (RFC 9727).** A deployment SHOULD serve `/.well-known/api-catalog` (RFC 9727) containing
a `service-desc` link relation pointing to `{base}/{surface}/openapi.json`, under the rules of 5.2.2. `atip/2` defines no
custom `/.well-known/` URI of its own.

## 6. Streams over Server-Sent Events

6.1. **SSE framing (Table T8).** When a request invokes an operation with a `stream` output and preconditions pass, the
server responds with HTTP `200 OK`, `Content-Type: text/event-stream` (WHATWG HTML Server-Sent Events), and
`Cache-Control: no-store`. Each stream item (`schema/stream-line.schema.json`, `spec/core.md` 10.1) is sent as one SSE
event:

- `event: <type>` where `<type>` is `start`, `event` or `end`;
- `data: <compact UTF-8 JSON of the stream item>` (the full `{type, ...}` object on a single `data:` line);
- terminated by a blank line (`\n\n`).

No SSE `id:` field or `retry:` field is used, and stream resumption via `Last-Event-ID` is not supported: a stream that
disconnects before the `end` event is treated as a cut stream (`spec/core.md` 10.2).

6.2. **Outcome and pre-stream refusal.** Once the HTTP `200 OK` header and `start` event are sent, the HTTP status code
is already fixed at `200`; the operation's final outcome (`ok: true` or `ok: false`) is carried by the `result` envelope
inside the `end` event. If the operation refuses before the stream begins (`error.refused: true`), the server MUST NOT
open an SSE stream: it returns a normal `Content-Type: application/problem+json` failure response with the HTTP status
code from ATIP-0014 Table T3 (ATIP-0014 3).

## 7. Accepted work and monitors

7.1. **Starting accepted work (Table T7).** When an operation that declares `async: {monitor: "<operation_id>"}`
(`spec/core.md` 9.1) accepts work, it responds with HTTP `202 Accepted`, `Content-Type: application/json`,
`Cache-Control: no-store`, and the accepted response envelope (`ok: true`, `meta.work: {id, state: "working", createdAt,
updatedAt}`, and `meta.next[0]` pointing to the monitor operation with `"wait": true`). When the monitor step in
`meta.next[0]`, taken without `wait` and `timeout`, renders to a `GET` request (ATIP-0037 4, such as `deploys.get` rendering to
`GET {base}/{surface}/deploys/{id}`), the `202 Accepted` response MUST also carry `Location` set to that `GET` URL. HTTP
`Prefer` headers (`respond-async`, `wait=N`, RFC 7240) are not read.

7.2. **Calling the monitor (Table T7).** The caller checks or waits on the work by invoking the monitor operation
(typically `GET {base}/{surface}/deploys/{id}` without `wait`, or `QUERY {base}/{surface}/deploys/{id}` with
`{"wait": true, "timeout": "30s"}`):

| Monitor call and work state | HTTP method | HTTP status | `ok` | Envelope summary |
|---|---|---|---|---|
| Without `"wait": true`, in any state (`working`, `done`, `failed`, `cancelled`) | `GET` (or `QUERY` if body args exist) | `200 OK` | `true` | `meta.work.state` reports the state; `data` holds the status or final report |
| With `"wait": true` (and optional `"timeout": "<DURATION>"`), work reaches `"done"` | `QUERY` | `200 OK` | `true` | `meta.work.state: "done"`, `data` is the work's report |
| With `"wait": true`, work reaches `"failed"` | `QUERY` | `422 Unprocessable Content` when the tool's `<SUBJECT>_FAILED` code has `verdict: true`, else `500 Internal Server Error` | `false` | Problem body carrying the tool's `<SUBJECT>_FAILED` code (`refused: false`), `meta.work.state: "failed"` |
| With `"wait": true`, work reaches `"cancelled"` | `QUERY` | `500 Internal Server Error` | `false` | Problem body carrying the tool's `<SUBJECT>_INCOMPLETE` (or non-verdict `<SUBJECT>_FAILED`) code (`refused: false`), `meta.work.state: "cancelled"` |
| With `"wait": true`, wait times out while still `"working"` | `QUERY` | `504 Gateway Timeout` | `false` | Problem body carrying the tool's `<SUBJECT>_TIMEOUT` code (`refused: false`, `retryable: true`), `meta.work.state: "working"`, `meta.next[0]` repeats the wait step |
| Unknown work identifier (with or without `"wait"`) | `GET` or `QUERY` | `404 Not Found` | `false` | Problem body carrying the tool's `<SUBJECT>_NOT_FOUND` code (`refused: true`) |

## 8. Conformance and checker verification

8.1. Moved to `ATIP-0009` 2.2.

8.2. **What the checker verifies on HTTP** (informative; see `approaches/checker.md`). When invoked with
`atip check --bin <BINARY> --binding http`, the checker starts the server using the fixture's `serve` entry, runs the
core checks (`spec/core.md` 3.6) through the HTTP driver (rendering steps by ATIP-0037 4 using the catalog tree), and
additionally verifies:

- route and method folding (ATIP-0037 1, 2), `Accept-Query: application/json` on every response of a route that accepts
  `QUERY`, and `OPTIONS` returning `204` with `Allow`, `Accept-Query` and `Link` (ATIP-0037 2.3);
- every ATIP-0014 Table T3 status code mapping against `ok`, `error.refused`, the error code's condition and `verdict` (`200`,
  `201` with `Location` on `create`, `202` with `Location` on `async` start, `304` on `If-None-Match`, `400`, `401` with
  `WWW-Authenticate`, `403`, `404`, `405` with `Allow`, `409`, `410` on expired item `id`, `413`, `415`, `422` on value
  refusals and negative verdicts, `429` with `Retry-After` on `LIMITED`, `500`, `501`, `503` with `Retry-After`, `504`),
  `Content-Type: application/json` on 2xx responses, and RFC 9457 `Content-Type: application/problem+json` carrying
  `type`, `title`, `status`, `detail` and the failure envelope on 4xx/5xx responses (ATIP-0014 1.1, ATIP-0015 1.1, ATIP-0014 3);
- `GET {base}/{surface}/schema/errors/{CODE}` matching the `schema` entry for every registered error code (ATIP-0015 2.1);
- `Cache-Control: no-store` on operation responses, `Cache-Control` with `max-age` and `ETag` on `schema`, `skills.list`,
  `skills.get` and discovery routes, and `304 Not Modified` on `If-None-Match` (ATIP-0016 1);
- `Link: <...>; rel="next"` on `GET` `list` responses with `meta.page.nextCursor`, and its absence on `QUERY` `list`
  responses (ATIP-0014 2);
- each step of ATIP-0038 Table T10 in order: invalid credentials (`401`), unknown routes and unauthenticated route-enumeration
  protection (ATIP-0017 2.1), disallowed methods (`405`), body on `GET`/`DELETE` (`400`), missing or wrong `Content-Type`
  (`400`/`415`), malformed or duplicate URL query parameters (`400`), malformed `Idempotency-Key` Structured Field String
  syntax (`400`), oversized body (`413`), malformed JSON (`400`), and argument / carrier validation (`422`);
- `200 OK` with `Content-Type: text/event-stream` and `start`/`event`/`end` SSE events on stream operations, plus
  `application/problem+json` failure responses when a stream refuses before starting (6);
- equality of `GET {base}/{surface}/openapi.json` with the OpenAPI 3.2.1 document derived from the `schema` catalog
  (5.2);
- when checked together with the CLI or MCP binding of the same tool, parity of catalog operation documents (apart from
  `cli`) and response envelopes across reachable operations (ATIP-0025 1.1).
