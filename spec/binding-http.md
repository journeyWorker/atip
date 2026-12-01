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
| Surface prefix | `tree.surface` (`"v1"`) | `{base}/{surface}` (`/v1`); `meta.contract` and `meta.contractVersion` never appear in the URL | 2.1 |
| Standard verbs on collection `c` | `c.list`, `c.get`, `c.create`, `c.update`, `c.delete` | `GET` or `QUERY /{surface}/c`; `GET` or `QUERY /{surface}/c/{id}`; `POST /{surface}/c`; `PATCH /{surface}/c/{id}`; `DELETE /{surface}/c/{id}` | 2.1, 2.2 |
| Action `c.verb`; root `verb` | `on: "collection"` or `"item"`, `effect`; root `verb` | `GET`/`QUERY` (`read`) or `POST` (`write`/`destructive`) on `/{surface}/c/{verb}`, `/{surface}/c/{id}/{verb}`, or `/{surface}/{verb}` | 2.1, 2.2 |
| Target `id` (`on: "item"`) and `parent` | Reserved arguments `id`, `parent` | URL path segments (`/{surface}/{parent_collection}/{parent}/c/{id}`) | 2.1, 2.3 |
| Control arguments | `limit`, `cursor`, `all`, `fields`, `commit`, `planDigest` | URL query parameters (`?limit=50&fields=name,profile.name`) | 2.3 |
| `idempotencyKey` | Reserved argument `idempotencyKey` | Request header `Idempotency-Key` as an RFC 9651 Structured Field String (`"k-7"`) | 2.3, 3.4 |
| All other arguments (`where`, `sort`, `include`, operation arguments, `create` `id`) | Members of the input document | UTF-8 JSON object request body (`Content-Type: application/json`) on `QUERY`, `POST`, `PATCH` | 2.3 |
| Success response | `{ok: true, data, meta}` | `200 OK` (`201 Created` with `Location` on `create`; `202 Accepted` with `Location` on `async` start), `Content-Type: application/json`, compact envelope body | 3.1, 4.1 |
| Failure response | `{ok: false, error, data?, meta}` | Deterministic 4xx/5xx status (Table T3), `Content-Type: application/problem+json`, RFC 9457 object (`type`, `title`, `status`, `detail`) carrying `ok`, `error`, `data?`, `meta` | 3.1.2, 4.1 |
| Stream | `start`, `event`, `end` items | HTTP `200 OK`, `Content-Type: text/event-stream` (`event: start\|event\|end`, `data: <JSON>`) | 6 |
| Step `{operation, arguments}` | Transport-free step in `meta.next` | Folded from the catalog tree into method, path, URL query parameters, `Idempotency-Key` and JSON body | 3.3 |
| Discovery | `schema`, `skills.list`, `skills.get` | `GET`/`QUERY /{surface}/schema`, `GET /{surface}/schema/errors/{CODE}`, `GET /{surface}/skills`, `GET`/`QUERY /{surface}/skills/{id}`, derived `GET /{surface}/openapi.json`, and `/.well-known/api-catalog` (SHOULD) | 5 |

## 2. Routes, methods and request framing

### 2.1. Surface prefix, routes and path resolution (Table T1)

2.1.1. **`{base}` and `{surface}`.** `{base}` is the optional deployment URL prefix under which the tool is mounted
(such as `""` at `https://api.example.com` or `"/acme"` at `https://api.example.com/acme`). `{surface}` is the tool's
surface version segment declared in `tree.surface` (`"v1"`, `spec/core.md` 12.3), which is always the first segment
under `{base}` (`{base}/v1/...`). The protocol contract version (`atip/2`, `2.0`) travels in `meta.contract` and
`meta.contractVersion` inside the envelope and MUST NOT appear as a URL segment.

2.1.2. **Route folding from the operation declaration.** Every operation's HTTP path and method follow mechanically from
its `{collection}.{verb}` name, its `effect`, its `on` scope (`"collection"` or `"item"`), and its collection's
`parent` and `singleton` properties (`spec/core.md` 4.1); nothing is chosen per route:

| Operation declaration | HTTP method(s) | Route under `{base}` |
|---|---|---|
| `c.list` | `GET`, `HEAD`, `QUERY` | `/{surface}/c` |
| `c.get` (non-singleton) | `GET`, `HEAD`, `QUERY` (when `c` has `include` or other body arguments) | `/{surface}/c/{id}` |
| `c.create` | `POST` | `/{surface}/c` |
| `c.update` (non-singleton) | `PATCH` | `/{surface}/c/{id}` |
| `c.delete` | `DELETE` | `/{surface}/c/{id}` |
| Action `c.verb`, `on: "collection"`, `effect: "read"` | `GET`, `HEAD`, `QUERY` | `/{surface}/c/{verb}` |
| Action `c.verb`, `on: "collection"`, `effect: "write"` or `"destructive"` | `POST` | `/{surface}/c/{verb}` |
| Action `c.verb`, `on: "item"`, `effect: "read"` | `GET`, `HEAD`, `QUERY` | `/{surface}/c/{id}/{verb}` |
| Action `c.verb`, `on: "item"`, `effect: "write"` or `"destructive"` | `POST` | `/{surface}/c/{id}/{verb}` |
| Singleton `s.get` | `GET`, `HEAD`, `QUERY` | `/{surface}/s` |
| Singleton `s.update` | `PATCH` | `/{surface}/s` |
| Singleton action `s.verb` (`on: "collection"`) | `GET`/`HEAD`/`QUERY` (`read`) or `POST` (`write`/`destructive`) | `/{surface}/s/{verb}` |
| Root operation `verb` (`schema`, `lint`, `build`) | `GET`/`HEAD`/`QUERY` (`read`) or `POST` (`write`/`destructive`) | `/{surface}/{verb}` |
| Any operation on a collection `c` with `parent: "p"` | Same method as above | `/{surface}/p/{parent}/c...` (e.g. `GET /{surface}/plans/{parent}/plan-items/{id}`) |

2.1.3. **Path resolution and collision rules.** The server resolves the path its HTTP stack delivers, and
percent-decodes each segment once. A path with dot-segments (`.`, `..`, or their percent-encoded forms) is equivalent to
the path RFC 3986 §5.2.4 reduces it to, and many stacks deliver only the reduced path (the Fetch `Request` of Bun,
Deno and Workers does); the server then answers the reduced path. The server applies no reduction of its own: a `.` or
`..` segment that does reach it in the position of an `id` or `parent` is that value, and is refused under
`spec/core.md` 4.1.4. What keeps a dot-segment from selecting another resource is the caller's side of that rule: a
tool issues no such `id`, and a client refuses to render one into a path (3.3). The server then matches
the segments from left to right against the HTTP catalog using the collision rules R1–R5 of `spec/core.md` 4.1.3:

- After `/{surface}`, a segment matches either a root operation `verb` or a `collection` (disjoint by R1).
- After `/{surface}/{collection}`, a segment that equals the `verb` of an action with `on: "collection"` on that
  collection resolves to that action (R2: the action verb wins over an item `id`); otherwise, if the collection is not a
  singleton, the segment is taken as the item's `id`.
- After `/{surface}/{collection}/{id}`, a segment matches either the `verb` of an action with `on: "item"` on that
  collection or a child collection whose `parent` is `{collection}` (disjoint by R3).
- A request to bare `{base}` or `{base}/{surface}` (or `{base}/{surface}/`) names no operation and is refused with HTTP
  `400 Bad Request` and `OPERATION_REQUIRED`, `expected` listing the root operations and collections (`spec/core.md`
  4.1.2). Because on HTTP the method is the verb, no other path returns `OPERATION_REQUIRED`.
- Any other path that matches no operation route in the HTTP catalog is a missing resource (RFC 9110) and is refused
  with HTTP `404 Not Found` and `OPERATION_NOT_FOUND`. That includes a path that names a known collection which has no
  collection-scoped route (such as `/{surface}/c` when `c` offers only item-scoped operations), a path with an empty
  segment (`/{surface}/members/`, `/{surface}/pages//comments`, or a trailing slash on an operation route), and a path
  with a segment whose percent-decoded bytes are not UTF-8 (`/{surface}/members/%FF`): an empty or undecodable segment
  matches nothing, an item `id` or `parent` included. This rule covers requests that reach the tool's router. A request
  target that is not valid URI syntax (`%ZZ`) may be refused earlier by the HTTP server with `400 Bad Request` (RFC
  9112 §3.2), in a response this binding does not define; one that does reach the router matches nothing likewise. The
  `expected` of the `404` lists the operation ids of
  the deepest collection the path resolved before the segment that matched nothing (`/{surface}/members/7/nope` lists
  the `members.*` operation ids; `/{surface}/pages/3/comments/9/nope` lists `comments.*`), or the root list of
  `spec/core.md` 4.1.2 when no collection resolved (`/{surface}/nope`) (subject to the authentication ordering of Table
  T10 in 4.3, so unauthenticated requests to a closed deployment receive `401` instead).

### 2.2. `GET` or `QUERY` for `read` operations

2.2.1. **Selection per request.** A `read` operation (`list`, `get`, a `read` action, or a `read` root operation such as
`schema`) is invoked with `GET` (or `HEAD`) when, after the path segments (`id`, `parent`) and the URL query parameters
(the control arguments of 2.3) are extracted, no argument remains for the request body. It is invoked with `QUERY` (RFC
10008) and a JSON object body (`Content-Type: application/json`) when one or more non-control arguments (`where`, `sort`,
`include`, or the operation's own arguments) are passed. A `QUERY` request whose JSON body is `{}` (or zero bytes with
`Content-Type: application/json`) is also accepted and answered identically to the `GET`.

2.2.2. **Allowed methods on a `read` route.** A `read` route accepts `GET` and `HEAD` unless the operation has a
`required: true` body argument, and accepts `QUERY` unless the operation declares no body arguments at all (an operation
that takes only `id`, `parent` and control arguments, such as a `get` on a collection without `query.relations`, takes
only `GET`, `HEAD` and `OPTIONS`). Every response (2xx, 304, 4xx or 5xx, `OPTIONS` included) from a route that accepts
`QUERY`—except a `401 Unauthorized` response with `reason: "MISSING"` (4.3.3)—MUST carry the header
`Accept-Query: application/json` (an RFC 9651 Structured Field List, RFC 10008 §3).

2.2.3. **`OPTIONS`.** Every route that serves one or more operations (and every discovery route of 5.2) accepts
`OPTIONS` in the order of Table T10 (4.3) and responds with HTTP `204 No Content`, `Allow` listing every method that
route accepts (`GET, HEAD, QUERY, POST, OPTIONS`), `Accept-Query: application/json` when `QUERY` is among them, and
`Link: <{base}/{surface}/openapi.json>; rel="service-desc"`.

### 2.3. Where each argument travels (Table T2)

The HTTP binding extracts the operation's input document from four places and reassembles them into one JSON input
document before running `Input` validation (`spec/core.md` 4.4 step 2). Each argument has exactly one carrier on HTTP:

| Argument | HTTP carrier | Reassembled key in input document | `error.field` on fault |
|---|---|---|---|
| `id` of an operation on an item (`get`, `update`, `delete`, `on: "item"`); `parent` | URL path segment, unencoded (`^[A-Za-z0-9._~-]+$`, neither `.` nor `..`, not a collection action verb by R2) | `"id"`, `"parent"` | `"/id"`, `"/parent"` |
| `id` of `create` or an `on: "collection"` action (where declared) | Member of the JSON request body | `"id"` | `"/id"` |
| The six control arguments: `limit`, `cursor`, `all`, `fields`, `commit`, `planDigest` | URL query parameters, at most one occurrence each, in the text form of 2.3.1 | `"limit"`, `"cursor"`, `"all"`, `"fields"`, `"commit"`, `"planDigest"` | `"/limit"`, `"/cursor"`, `"/all"`, `"/fields"`, `"/commit"`, `"/planDigest"` |
| `idempotencyKey` | Request header `Idempotency-Key` as an RFC 9651 Structured Field String (3.4), on `POST`, `PATCH` or `DELETE` | `"idempotencyKey"` | `"/idempotencyKey"` |
| Credentials | `Authorization` header (never in the input document) | — | — |
| All other arguments (`where`, `sort`, `include`, `dryRun`, `wait`, `timeout`, and operation arguments) | Members of the UTF-8 JSON object request body (`Content-Type: application/json`) on `QUERY`, `POST`, `PATCH` | Their camelCase argument names | `"/<name>"` (`"/where"`, `"/tag"`, etc.) |

2.3.1. **Text form of control arguments in the URL query string.** Only the six control arguments (and only those
accepted by the operation) may appear in the URL query string on an operation route. Each parameter value is
percent-decoded once by RFC 3986 (a raw `+` is U+002B PLUS SIGN, never a space) and parsed according to this table:

| Control argument | Valid URL text form | Malformed syntax (`400`, `SYNTAX`) | Invalid domain value (`422`, `INVALID_VALUE`) |
|---|---|---|---|
| `limit` | Base-10 digits `^(0\|[1-9][0-9]*)$` within ±(2^53−1) (e.g. `limit=50`) | Non-digits, sign, leading zero (`?limit=abc`, `?limit=05`, `?limit=`) | `limit=0`, or above `query.limits.maxLimit` |
| `all`, `commit` | Exact lowercase `"true"` or `"false"` (`commit=true`) | `"1"`, `"yes"`, `"TRUE"`, empty `?all=` or bare `?all` | — |
| `cursor`, `planDigest` | Percent-encoded string (`planDigest=sha256%3A9f2c...`) | Invalid percent-encoding (`%ZZ`) | Empty string (`?cursor=`), or rejected by `CURSOR_INVALID` / `PLAN_STALE` |
| `fields` | Comma-separated Annex F1 field paths, percent-encoded (`fields=name,profile.name`); commas inside bracketed keys `["..."]` do not split | Invalid percent-encoding | Empty piece (`?fields=a,,b` or `?fields=`), or path not in `outputs[].fields.paths` |

A query parameter that is not one of the six control arguments, a control argument not accepted by the operation, a
control argument given more than once (`?limit=10&limit=20`), or a control argument whose text fails the syntax column
above is a framing error: HTTP `400 Bad Request`, `INPUT_INVALID`, reason `SYNTAX`, with `error.field` set to the
control argument's pointer (`"/limit"`) when the parameter name is one of the six control arguments and `""` otherwise.

2.3.2. **One carrier per argument.** An argument that belongs to the URL path (`id` on an item operation, `parent`), the
URL query string (the six control arguments), or the `Idempotency-Key` header (`idempotencyKey`) MUST NOT appear inside
the JSON request body. If the JSON request body contains any of those keys, it is refused during `Input` validation as an
unknown body property with HTTP `422 Unprocessable Content`, `INPUT_INVALID`, reason `UNKNOWN_ARGUMENT`, `field`
`"/<key>"`.

2.3.3. **Request body rules by method.**

- A request **has a body** when it carries `Content-Length` above `0` or any `Transfer-Encoding` header (RFC 9112 §6.3).
- On `GET`, `HEAD`, `DELETE` and `OPTIONS`, the request MUST NOT have a body. A `GET`, `HEAD`, `DELETE` or `OPTIONS`
  request that has a body is refused with HTTP `400 Bad Request`, `INPUT_INVALID`, reason `SYNTAX`, `field` `""`.
- On `QUERY`, the request MUST carry `Content-Type: application/json` (parameters such as `charset=utf-8` allowed), even
  when the body is zero bytes (RFC 10008 §2). A `QUERY` without `Content-Type` is refused with `400 Bad Request`
  (`INPUT_INVALID`, reason `SYNTAX`); a `QUERY` with any other media type is refused with `415 Unsupported Media Type`
  and `Accept-Query: application/json`. A zero-byte body (or empty chunked body) with `Content-Type: application/json` is
  parsed as `{}`.
- On `POST` and `PATCH`, a request without a body (`Content-Length: 0` or no body headers) is accepted as `{}` with or
  without `Content-Type`. A `POST` or `PATCH` that has a body and lacks `Content-Type` is refused with `400 Bad Request`
  (`INPUT_INVALID`, reason `SYNTAX`); one whose `Content-Type` is not `application/json` is refused with `415
  Unsupported Media Type` and `Accept: application/json` (plus `Accept-Query: application/json` if the path also accepts
  `QUERY`).
- `Accept` request headers are not negotiated: the server always responds with `application/json` (on 2xx),
  `application/problem+json` (on 4xx/5xx), or `text/event-stream` (on a started stream).

2.3.4. **Credentials.** Credentials arrive through HTTP authentication headers (such as `Authorization: Bearer <token>`,
RFC 9110) and never as members of the JSON request body (`spec/core.md` 14.3). A request that presents a valid
credential has a **caller**; a request that presents none has no caller and proceeds to route, method and caller checks
(steps 2 to 5 of Table T10); a request that presents an invalid or expired credential is refused at step 1 (`401`).
Which operations answer a request without a caller (typically `schema`, `skills.list` and `skills.get`) is the
deployment's choice; the catalog does not record it.

## 3. Response framing, step rendering, caching and exchanges

### 3.1. Success and failure response bodies (Table T4)

3.1.1. **Success body (`application/json`).** Every non-stream 2xx response (`200 OK`, `201 Created`, `202 Accepted`)
has `Content-Type: application/json` and a body consisting of one compact UTF-8 JSON success envelope
(`schema/envelope.schema.json`, `spec/core.md` 5): `{ok: true, data, meta}`.

3.1.2. **Failure body (`application/problem+json`, RFC 9457).** Every 4xx or 5xx response handled by the tool has
`Content-Type: application/problem+json` and a body consisting of one compact UTF-8 JSON object that combines the four
standard RFC 9457 problem details members with the entire `atip/2` failure envelope (`ok`, `error`, optional partial
`data`, `meta`) at the top level:

```json
{
  "type": "/v1/schema/errors/MEMBER_NOT_FOUND",
  "title": "No member has this identifier",
  "status": 404,
  "detail": "no member has id 41",
  "ok": false,
  "error": {
    "code": "MEMBER_NOT_FOUND",
    "reason": "NEVER_EXISTED",
    "message": "no member has id 41",
    "retryable": false,
    "refused": true,
    "field": "/id",
    "hint": {
      "text": "list the members",
      "operation": "members.list",
      "arguments": {}
    }
  },
  "meta": {
    "operation": "members.get",
    "contract": "atip/2",
    "contractVersion": "2.0",
    "schemaVersion": "1.0",
    "tool": "acme",
    "toolVersion": "1.0.0"
  }
}
```

| Member | Value | Rule |
|---|---|---|
| `type` | `"{base}/{surface}/schema/errors/<error.code>"` | Relative URI path to the code's registry entry on this deployment (`GET /{surface}/schema/errors/<CODE>`, 5.1.3). |
| `title` | The code's registered `meaning` from the error registry | Constant across occurrences of `<error.code>` (RFC 9457 §3.1.3). |
| `status` | The HTTP status code integer (`400`, `404`, `422`, …) | MUST equal the HTTP response status code (RFC 9457 §3.1.2). |
| `detail` | `error.message` | Equal to `error.message` (RFC 9457 §3.1.4). |
| `instance` | OPTIONAL URI reference identifying this occurrence | Omitted unless the deployment assigns one (RFC 9457 §3.1.5). |
| `ok`, `error`, `data` (optional), `meta` | The exact `atip/2` failure envelope members (`spec/core.md` 5, 6) | RFC 9457 §3.2 extension members. Stripping `type`, `title`, `status`, `detail` and `instance` yields the exact `schema/envelope.schema.json` failure envelope for parity checks (`spec/core.md` 3.5). |

### 3.2. Standard verbs, preview and commit, paging and field selection (Tables T5, T6)

- **Creating an item (`create`, `POST /{surface}/c`)**: When a `create` operation creates its item (`ok: true`, and not a
  `dryRun`), it responds with HTTP `201 Created` and sets `Location: {base}/{surface}[/{parent_collection}/{parent}]/c/{data.id}`.
  When invoked with `"dryRun": true` in the body, it creates nothing and responds with HTTP `200 OK` and no `Location`
  header.
- **Preview and commit (`spec/core.md` 7.5, Table T5)**: Invoking a `destructive` operation (`DELETE /{surface}/c/{id}`,
  `PATCH /{surface}/c/{id}`, or `POST /{surface}/c/.../{verb}`) without `commit=true` in the URL query string computes
  the preview plan, changes nothing, and responds with HTTP `200 OK` (`data.planDigest`, `data.effects`,
  `data.committed: false`, and the commit step in `meta.next[0]`). Invoking the same route with
  `?commit=true&planDigest=<percent-encoded digest>` commits the plan (`200 OK`, `data.committed: true`) or, if the
  recomputed digest differs, refuses with HTTP `409 Conflict` and `PLAN_STALE`. HTTP `If-Match` is neither required nor
  read for plan digests.
- **Paging, field selection and queries (`spec/core.md` 8, Table T6)**: `limit`, `cursor`, `all` and `fields` travel in
  the URL query string (`?limit=50&fields=name,profile.name`); `where`, `sort` and `include` travel in the `QUERY` JSON
  request body (`spec/annex-query.md`). A `list` response carries `data.items` and `meta.page`. When a `list` request was
  made with `GET` (or `HEAD`) and `meta.page.nextCursor` is present, the response MUST also carry
  `Link: <{same path and query with cursor replaced by nextCursor}>; rel="next"` (RFC 8288). When the `list` request was
  made with `QUERY`, the response MUST NOT carry a `rel="next"` `Link` header, because following a link with `GET` would
  drop the `QUERY` body. A bad cursor (`CURSOR_INVALID`, `field` `"/cursor"`) returns HTTP `422 Unprocessable Content`.

### 3.3. Rendering a step `{operation, arguments}` to an HTTP request (Table T9)

A caller renders a core step `{operation, arguments}` into an HTTP request using the catalog's `tree` (`surface`,
`collections`, `operations`):

1. **Validate path arguments locally.** If `arguments` holds `parent`, or holds `id` for an operation on an item (`get`,
   `update`, `delete`, or an action with `on: "item"` on a non-singleton collection), verify that each value matches
   `^[A-Za-z0-9._~-]+$`, is neither `"."` nor `".."`, for `id` does not equal the verb of any `on: "collection"` action
   on that collection, and for `parent` does not equal the verb of any `on: "collection"` action on the parent
   collection (`spec/core.md` 4.1.3 R2, 4.1.4). Refuse to render if any check fails.
2. **Build the URL path:**
   - For a root operation (`operation` has no `.`): `{base}/{surface}/{operation}`.
   - For a collection operation `c.verb`: start with `{base}/{surface}` (if `c` declares `parent: "p"`, append
     `/{p}/{arguments.parent}`), then append `/{c}`. If the operation is on an item (`get`, `update`, `delete`, or an
     action with `on: "item"`) and `c` is not `singleton: true`, append `/{arguments.id}`. If `verb` is not one of the
     five standard verbs (`list`, `get`, `create`, `update`, `delete`), append `/{verb}`.
3. **Extract URL query parameters:** For each of the six control arguments (`commit`, `planDigest`, `limit`, `cursor`,
   `all`, `fields`) present in `arguments`, format its value according to 2.3.1 (`fields` joined by `,`, each value
   percent-encoded by RFC 3986) and append it to the URL query string.
4. **Extract `Idempotency-Key`:** If `idempotencyKey` is present in `arguments`, set the request header
   `Idempotency-Key` to the RFC 9651 Structured Field String serialisation of `arguments.idempotencyKey` (enclosed in
   `"..."` with `\` and `"` escaped).
5. **Build the body and select the HTTP method:** Let `bodyArgs` be `arguments` with `parent`, the six control
   arguments, `idempotencyKey`, and (for an operation on an item) `id` removed:
   - If the operation's `effect` is `"read"`: if `bodyArgs` has no keys, the method is `GET` with no request body; if
     `bodyArgs` has at least one key, the method is `QUERY` with `Content-Type: application/json` and `bodyArgs`
     serialised as compact UTF-8 JSON.
   - If the verb is `create` (or any `write`/`destructive` action or root operation): the method is `POST`, with
     `Content-Type: application/json` and `bodyArgs` (`{}` when empty) as the JSON body.
   - If the verb is `update`: the method is `PATCH`, with `Content-Type: application/json` and `bodyArgs` (`{}` when
     empty) as the JSON body.
   - If the verb is `delete`: the method is `DELETE` with no request body.

### 3.4. Idempotency keys (`Idempotency-Key` header)

3.4.1. On HTTP, the reserved argument `idempotencyKey` (`spec/core.md` 7.4) travels exclusively in the request header
`Idempotency-Key` on `POST`, `PATCH` and `DELETE` requests, formatted as an RFC 9651 Structured Field String
(`Idempotency-Key: "8e03978e-40d5-43e8-bc93-6894a57f9324"`).

3.4.2. If `Idempotency-Key` is present on a `POST`, `PATCH` or `DELETE` request:

- If the header field value is not a valid RFC 9651 Structured Field String (for example, unquoted text, a list, or
  invalid escaping), the server refuses at framing (Table T10 step 8) with HTTP `400 Bad Request`, `INPUT_INVALID`,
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

Because `GET` and `QUERY` responses and `404`, `405`, `410` and `501` status codes are cacheable by default under RFC
9110 and RFC 10008, every HTTP response from an ATIP server MUST carry an explicit `Cache-Control` header (RFC 9111):

| Response | Required caching headers and behaviour |
|---|---|
| Every operation response (2xx, 4xx or 5xx), except `schema`, `skills.list` and `skills.get` on success | `Cache-Control: no-store` |
| Successful (`200 OK`) response of `schema`, `skills.list`, `skills.get`, `GET /{surface}/openapi.json`, `GET /{surface}/schema/errors/{CODE}`, and `GET /.well-known/api-catalog` | `Cache-Control: public, max-age=<n>` (when the catalog is identical for all callers) or `Cache-Control: private, max-age=<n>` (when filtered by caller authorisation), where `<n>` is a non-negative integer chosen by the deployment, together with `ETag` computed over the response `data` (weak `W/"..."` when `meta` varies per request) |
| Any of the cacheable discovery/guide routes above when the request carries a matching `If-None-Match` header (`GET`, `HEAD` or `QUERY`) | HTTP `304 Not Modified` with the same `Cache-Control` and `ETag` headers and an empty body (weak comparison per RFC 9110 §13.1.2) |

## 4. Outcome, HTTP status mapping and request processing order

### 4.1. Condition-to-status mapping (Table T3)

`ok` is `true` if and only if the HTTP status code is `2xx` (`200`, `201`, `202`). On failure (`ok: false`), the HTTP
status code is determined strictly by the framing failure rule of 4.3 (Table T10) or by `error.code`, its condition and
its registered `verdict` (`spec/core.md` 6.2, 6.4, 6.5), and is never chosen ad hoc at a call site:

| Outcome, condition or core code | `error.refused` | HTTP status | Required response headers |
|---|---|---|---|
| Success (`ok: true`, general, including preview of a `destructive` operation and `dryRun: true`) | — | `200 OK` | `Content-Type: application/json` (or `text/event-stream` for a stream, 6.1), `Cache-Control` (3.5); `Link: <...>; rel="next"` on a `GET` `list` with `meta.page.nextCursor` (3.2) |
| Success (`ok: true`) on `create` that created an item (not `dryRun`) | — | `201 Created` | `Content-Type: application/json`, `Location: {base}/{surface}[/{parent_collection}/{parent}]/c/{data.id}`, `Cache-Control: no-store` |
| Accepted async start (`ok: true`, `async` operation, 7.1) | — | `202 Accepted` | `Content-Type: application/json`, `Cache-Control: no-store`; `Location` when the monitor step without `wait`/`timeout` renders to a `GET` (7.1) |
| Unchanged discovery or guide on `If-None-Match` (3.5) | — | `304 Not Modified` | `Cache-Control`, `ETag` (no body) |
| Framing failure: malformed URL query parameter, body on `GET`/`DELETE`, missing `Content-Type`, invalid JSON (`NOT_JSON`, `NOT_OBJECT`), malformed `Idempotency-Key` syntax (4.3) | `true` | `400 Bad Request` | `Content-Type: application/problem+json`, `Cache-Control: no-store` |
| `REQUIRED` (except `AUTHENTICATION_REQUIRED`), including `OPERATION_REQUIRED` | `true` | `400 Bad Request` | `Content-Type: application/problem+json`, `Cache-Control: no-store` |
| `AUTHENTICATION_REQUIRED` | `true` | `401 Unauthorized` | `Content-Type: application/problem+json`, `WWW-Authenticate` (4.3.4), `Cache-Control: no-store` |
| `DENIED` | `true` | `403 Forbidden` | `Content-Type: application/problem+json`, `Cache-Control: no-store` |
| `NOT_FOUND` (`OPERATION_NOT_FOUND`, `<SUBJECT>_NOT_FOUND`, etc.) | `true` | `404 Not Found` | `Content-Type: application/problem+json`, `Cache-Control: no-store` |
| Framing failure: method not allowed on route (4.3) | `true` | `405 Method Not Allowed` | `Content-Type: application/problem+json`, `Allow`, `Cache-Control: no-store` |
| `EXISTS`, `CONFLICT`, `STALE` (`INPUT_CONFLICT`, `PLAN_STALE`, `IDEMPOTENCY_KEY_CONFLICT`, etc.) | `true` | `409 Conflict` | `Content-Type: application/problem+json`, `Cache-Control: no-store` |
| `EXPIRED` when `error.field` is `"/id"` (the target item itself has expired) | `true` | `410 Gone` | `Content-Type: application/problem+json`, `Cache-Control: no-store` |
| `EXPIRED` when `error.field` is not `"/id"` (an expired lease, token or argument in the request) | `true` | `409 Conflict` | `Content-Type: application/problem+json`, `Cache-Control: no-store` |
| `TOO_LARGE` (`INPUT_TOO_LARGE` with `TOO_MANY_BYTES` or `TOO_COMPLEX`, etc.) | `true` | `413 Content Too Large` | `Content-Type: application/problem+json`, `Cache-Control: no-store` |
| Framing failure: unsupported media type (4.3) | `true` | `415 Unsupported Media Type` | `Content-Type: application/problem+json`, `Accept-Query: application/json` (if route accepts `QUERY`) or `Accept: application/json`, `Cache-Control: no-store` |
| `INVALID`: input document or argument validation failure (`INPUT_INVALID` with `UNKNOWN_ARGUMENT`, `MISSING_ARGUMENT`, `INVALID_VALUE`, `CONSTRAINT`, `UNKNOWN_FIELD`, `OPERATOR_NOT_ALLOWED`, `SORT_NOT_ALLOWED`, `RELATION_NOT_ALLOWED`; `CURSOR_INVALID`; tool `<SUBJECT>_INVALID`) | `true` | `422 Unprocessable Content` | `Content-Type: application/problem+json`, `Cache-Control: no-store` |
| `FAILED` whose code is registered with `verdict: true`, and `UNVERIFIABLE` (`spec/core.md` 6.5.1) | `false` | `422 Unprocessable Content` | `Content-Type: application/problem+json`, `Cache-Control: no-store` |
| `LIMITED` (rate, quota or concurrency allowance exhausted) | `true` | `429 Too Many Requests` | `Content-Type: application/problem+json`, `Cache-Control: no-store`; `Retry-After: <error.retryAfter>` when `error.retryAfter` is present |
| `CORRUPT` | `true` | `500 Internal Server Error` | `Content-Type: application/problem+json`, `Cache-Control: no-store` |
| `FAILED` (without `verdict: true`), `INCOMPLETE`, `INTERNAL` | `false` | `500 Internal Server Error` | `Content-Type: application/problem+json`, `Cache-Control: no-store` |
| `UNSUPPORTED` | `true` | `501 Not Implemented` | `Content-Type: application/problem+json`, `Cache-Control: no-store` |
| `UNAVAILABLE` (temporary overload, maintenance, held lock, unreachable backend) | `true` | `503 Service Unavailable` | `Content-Type: application/problem+json`, `Cache-Control: no-store`; `Retry-After: <error.retryAfter>` when `error.retryAfter` is present |
| `TIMEOUT` (monitor with `wait: true` whose wait timed out, 7.2) | `false` | `504 Gateway Timeout` | `Content-Type: application/problem+json`, `Cache-Control: no-store`; `Retry-After: <error.retryAfter>` when `error.retryAfter` is present |

Every response from a route that accepts `QUERY`, except a `401 Unauthorized` response with `reason: "MISSING"` (4.3.3),
also includes `Accept-Query: application/json` (2.2.2).

### 4.2. Status and header semantics notes

1. **`400` vs. `422` on `INPUT_INVALID`.** `400 Bad Request` is returned only when the HTTP request frame itself is
   malformed (`reason: "SYNTAX"`, `"NOT_JSON"`, or `"NOT_OBJECT"`). Once the request frame is decoded into an input
   document, any validation, domain, query, constraint or validator refusal (`INVALID`, including `CURSOR_INVALID`)
   returns `422 Unprocessable Content` (RFC 9110 §15.5.21, RFC 10008 §2.1).
2. **`error.refused` is authoritative over 4xx vs. 5xx.** Because `FAILED` with `verdict: true` and `UNVERIFIABLE` map
   to `422` (`error.refused: false`), while `UNSUPPORTED` (`501`), `CORRUPT` (`500`) and `UNAVAILABLE` (`503`) map to
   5xx (`error.refused: true`), a caller MUST inspect `error.refused` in the envelope—never the 4xx/5xx class alone—to
   know whether the operation refused before starting.
3. **`Retry-After` and rate-limit headers.** On a `429`, `503` or `504` response, the server MUST emit
   `Retry-After: <error.retryAfter>` in the integer `delay-seconds` form (RFC 9110 §10.2.3) exactly when
   `error.retryAfter` (`spec/core.md` 6.1.1) is present, with the same value. A deployment MAY also emit `RateLimit` and
   `RateLimit-Policy` headers; `atip/2` defines no core
   fields for them, and `Retry-After` takes precedence when both are present.
4. **Unused HTTP status codes.** `412 Precondition Failed` and `428 Precondition Required` are never used: plan digests
   travel as the `planDigest` control argument, not in `If-Match` (3.2).

### 4.3. Request processing order (Table T10)

A server evaluates an incoming HTTP request in the order of Table T10. The first step that fails answers immediately with
`Content-Type: application/problem+json` (3.1.2), and no later step is evaluated:

| Step | Fails when | HTTP status | `error.code` and `reason` | Additional headers / `error.field` |
|---|---|---|---|---|
| 1. Credential | A credential is presented and is invalid or expired, on any route, the discovery routes (5.2.2) included. A request that presents none proceeds with no caller | `401 Unauthorized` | `AUTHENTICATION_REQUIRED`, reason `INVALID` or `EXPIRED` | `WWW-Authenticate`, `field` omitted |
| 2. Route | The URL path matches no operation or discovery route: bare `{base}` or `{base}/{surface}` (`OPERATION_REQUIRED`), or an unknown path or empty segment (`OPERATION_NOT_FOUND`, 2.1.3). When the request has no caller and the deployment requires authentication for any operation, both answer `401` instead (4.3.3) | `400 Bad Request` or `404 Not Found`; `401 Unauthorized` without a caller on a closed deployment | `OPERATION_REQUIRED` or `OPERATION_NOT_FOUND` (with `expected`); or `AUTHENTICATION_REQUIRED`, reason `MISSING` | `WWW-Authenticate` on `401`; `field` omitted |
| 3. Caller | The matched route (or every operation on that path) requires a caller and the request has none (2.3.4). The answer is identical to step 2's `401` for an unknown route (4.3.3) | `401 Unauthorized` | `AUTHENTICATION_REQUIRED`, reason `MISSING` | `WWW-Authenticate`, `field` omitted |
| 4. Method | The HTTP method is not accepted by any operation on the matched route (or `OPTIONS`, 2.2.3). If the method is `OPTIONS`, the server answers `204 No Content` with `Allow`, `Accept-Query` (if `QUERY` is accepted) and `Link` (2.2.3) and stops | `405 Method Not Allowed` | `INPUT_INVALID`, reason `SYNTAX` | `Allow: <methods>`, `field` `""` |
| 5. Operation caller | When a path serves both a public operation (e.g. `GET`) and a restricted operation (e.g. `POST`) and the selected method's operation requires a caller while the request has none (4.3.3) | `401 Unauthorized` | `AUTHENTICATION_REQUIRED`, reason `MISSING` | `WWW-Authenticate`, `field` omitted |
| 6. Body presence and media type | On `GET`, `HEAD`, `DELETE`: the request has a body (2.3.3). On `QUERY`: `Content-Type` is missing (`400`) or not `application/json` (`415`). On `POST`, `PATCH`: the request has a body and `Content-Type` is missing (`400`) or not `application/json` (`415`) | `400 Bad Request` or `415 Unsupported Media Type` | `INPUT_INVALID`, reason `SYNTAX` | On `415`: `Accept-Query: application/json` (if route accepts `QUERY`) or `Accept: application/json`; `field` `""` |
| 7. URL query parameters | A query parameter is not a control argument of the operation, is given twice, or its text value is not in the syntax of 2.3.1 | `400 Bad Request` | `INPUT_INVALID`, reason `SYNTAX` | `field` `"/<control>"` when the key is one of the six control arguments, else `""` |
| 8. `Idempotency-Key` syntax | An `Idempotency-Key` header is present and is not a valid RFC 9651 Structured Field String (3.4.2) | `400 Bad Request` | `INPUT_INVALID`, reason `SYNTAX` | `field` `"/idempotencyKey"` |
| 9. Body size | On `QUERY`, `POST`, `PATCH`: the body exceeds the operation's `input.maxBytes`, judged on `Content-Length` before reading when declared, else by reading at most `input.maxBytes + 1` bytes (4.4) | `413 Content Too Large` | `INPUT_TOO_LARGE`, reason `TOO_MANY_BYTES` | `Connection: close` (4.4), `field` `""` |
| 10. Body JSON | On `QUERY`, `POST`, `PATCH` with a non-empty body: the body is not valid UTF-8 JSON (`NOT_JSON`), or is valid JSON but not a JSON object (`NOT_OBJECT`) | `400 Bad Request` | `INPUT_INVALID`, reason `NOT_JSON` or `NOT_OBJECT` | `field` `""` |
| 11. Reassembly and input validation | Path arguments (`id`, `parent`), URL control arguments, `Idempotency-Key` and body members are reassembled into one input document (refusing any path/query/header argument key found inside the body with `UNKNOWN_ARGUMENT`, 2.3.2) and checked against `query.limits` (`INPUT_TOO_LARGE` `TOO_COMPLEX`), `Input`, the dot-segment and R2 rules on `id`/`parent`, the query profile (`spec/annex-query.md`), `constraints` and `validators` (`spec/core.md` 4.4 steps 2–3) | `422 Unprocessable Content` (or `413` for `INPUT_TOO_LARGE` `TOO_COMPLEX`, or the status of a validator/constraint's declared code) | `INPUT_INVALID` (or declared code / `INPUT_TOO_LARGE`) with its reason | `error.field` set to the RFC 6901 JSON Pointer; `expected` listing all declared arguments on `UNKNOWN_ARGUMENT` / `MISSING_ARGUMENT` |

4.3.1. **`meta.operation` on failures.** `meta.operation` is omitted on steps 1–5 (no `AUTHENTICATION_REQUIRED`,
`OPERATION_NOT_FOUND`, `OPERATION_REQUIRED` at the root, or `405` carries `meta.operation`). Once the method, route and
caller check select a specific operation (from step 6 onward), every failure envelope carries `meta.operation` set to
that operation's id and `meta.schemaVersion` set to the version of the output the request would have produced
(`spec/core.md` 5.8).

4.3.2. An unhandled crash before a problem envelope can be constructed answers `500 Internal Server Error`.

4.3.3. **The `401 MISSING` answers are one answer.** A request without a credential that names an unknown route (step 2)
and a request without a credential that names a known route or operation the deployment keeps closed (steps 3 and 5)
MUST be answered with the exact same status (`401`), the same headers (`Content-Type: application/problem+json`,
`Cache-Control: no-store`, and the same `WWW-Authenticate` challenge; never `Accept-Query`, which would reveal that the
route exists and accepts `QUERY`, 2.2.2) and the same problem envelope (`AUTHENTICATION_REQUIRED`, reason `MISSING`, the
same `message`/`detail`, no `hint`, no `field`, no `expected`, and no `meta.operation`; only `meta` members matching
`^x-` may differ). Any difference would let an unauthenticated caller enumerate routes.

4.3.4. **The `WWW-Authenticate` challenge.** When the deployment's authentication scheme is `Bearer`, the challenge on
every `401` follows RFC 6750 §3: it is never a bare `Bearer` and carries at least `realm` or another auth-param
(`Bearer realm="acme"`); it carries no `error` attribute when no bearer credential was presented (`reason: "MISSING"`);
and it carries `error="invalid_token"` when the credential was invalid or expired (`reason: "INVALID"` or `"EXPIRED"`).

### 4.4. Bodies without a declared length

A body that declares no `Content-Length` (a chunked body) is read until it ends or until `input.maxBytes + 1` bytes have
arrived. In the second case the server stops reading, refuses with step 9 (`413`) and SHOULD close the connection
(`Connection: close`), as it should after a `413` given on a declared `Content-Length` without reading the body.

## 5. Discovery and derived OpenAPI 3.2.1

### 5.1. Authoritative discovery (`schema`, `/schema/errors/{CODE}`, `skills.list`, `skills.get`, Table T11)

5.1.1. At L1, `{base}/{surface}/schema` serves the root `schema` operation (`spec/core.md` 12.1) with
`data.binding: "http"` in its `tree` answer: `GET {base}/{surface}/schema` returns the `tree` document (`{}`), and
`QUERY {base}/{surface}/schema` with a JSON body (`{"operation": "members.get"}`, `{"collection": "members"}`,
`{"errors": true}`, etc.) returns the selected catalog or registry document. In the HTTP catalog:

- Every operation with a `valueType: "path"` argument is omitted (`spec/core.md` 12.2.2).
- No argument carries a `cli` member, and no operation or output carries `input.batch`, `input.maxItems`,
  `output.batch`, `kind: "artifact"` or `mediaType` (`spec/annex-design.md` S2 rule 16).
- `schema` (and `skills.list` and `skills.get` at L2) are included in `tree.operations` (and `skills` in
  `tree.collections` at L2) with their own documents and `schemas` answers.

5.1.2. At L2, `GET {base}/{surface}/skills` (and `QUERY` when body arguments are used) serves `skills.list`, and
`GET {base}/{surface}/skills/{id}` (or `QUERY {base}/{surface}/skills/{id}` with `{"full": true}`) serves `skills.get`
(`spec/core.md` 12.8).

5.1.3. **Error registry entry URIs (`GET {base}/{surface}/schema/errors/{CODE}`).** Because every RFC 9457 problem body
sets `type` to `"{base}/{surface}/schema/errors/<CODE>"` (3.1.2), the server MUST serve
`GET {base}/{surface}/schema/errors/{CODE}` (and `HEAD`), returning the exact same response envelope as `QUERY
{base}/{surface}/schema` with `{"error": "<CODE>"}` (`200 OK` with `data.kind: "error"`, or `422 Unprocessable Content`
with `INPUT_INVALID` and `field: "/error"` when `<CODE>` is not in the error registry), with the caching headers of 3.5.

### 5.2. Derived OpenAPI 3.2.1 document (`GET {base}/{surface}/openapi.json`, Table T11)

5.2.1. At L1, the server MUST serve `GET {base}/{surface}/openapi.json` returning an OpenAPI 3.2.1
(`"openapi": "3.2.1"`) JSON document with `Content-Type: application/json` and the caching headers of 3.5. The OpenAPI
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
   method (`get`, `query`, `post`, `patch`, `delete`) by 2.1.2 and 2.2.2:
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
     order of the control-argument table (`commit`, `planDigest`, `limit`, `cursor`, `all`, `fields`, `spec/core.md`
     4.3.1), then, on `post`, `patch` or `delete` operations that accept `idempotencyKey`, the header parameter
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
     `c.create` without `async` (3.2), and `"200"` otherwise. An operation whose success status is `"202"` or `"201"`
     and that can answer without doing its work, because it declares `dryRun` or its `effect` is `"destructive"` (a
     preview), lists `"200"` as well: a preview or a dry run accepts no work and creates nothing, so it answers `200`
     (Table T3). The success responses are listed in ascending status order, each with the fixed `description` of
     Table T12:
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
       `spec/core.md` 12.5.4).
   - **Error responses**: one response entry (in ascending status order) for each HTTP status code that the operation's
     declared `errors` plus its implied core codes (`spec/core.md` 12.5.2, excluding the CLI-only `INPUT_CONFLICT` and
     `BATCH_INCOMPLETE`) map to under Table T3 (4.1)—including `400` (framing and `OPERATION_REQUIRED`), `401`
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
   included relation cut nodes) of any output declaring `fields` (`spec/annex-fields.md` F5, `spec/annex-query.md` Q5).

5.2.2. **Discovery routes.** `GET {base}/{surface}/openapi.json`, `GET {base}/{surface}/schema/errors/{CODE}` and
`GET /.well-known/api-catalog` answer `GET`, `HEAD` and `OPTIONS`; every other method answers `405` with
`Allow: GET, HEAD, OPTIONS`. Table T10 step 1 applies to the discovery routes as to every route (an invalid or expired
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
code from Table T3 (4.1).

## 7. Accepted work and monitors

7.1. **Starting accepted work (Table T7).** When an operation that declares `async: {monitor: "<operation_id>"}`
(`spec/core.md` 9.1) accepts work, it responds with HTTP `202 Accepted`, `Content-Type: application/json`,
`Cache-Control: no-store`, and the accepted response envelope (`ok: true`, `meta.work: {id, state: "working", createdAt,
updatedAt}`, and `meta.next[0]` pointing to the monitor operation with `"wait": true`). When the monitor step in
`meta.next[0]`, taken without `wait` and `timeout`, renders to a `GET` request (3.3, such as `deploys.get` rendering to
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

8.1. **Levels on HTTP.** An HTTP tool claims `"ATIP 2.0 HTTP L0"`, `"ATIP 2.0 HTTP L1"` or `"ATIP 2.0 HTTP L2"` as
defined in `spec/core.md` 3.2.

8.2. **What the checker verifies on HTTP** (informative; see `approaches/checker.md`). When invoked with
`atip check --bin <BINARY> --binding http`, the checker starts the server using the fixture's `serve` entry, runs the
core checks (`spec/core.md` 3.6) through the HTTP driver (rendering steps by 3.3 using the catalog tree), and
additionally verifies:

- route and method folding (2.1, 2.2), `Accept-Query: application/json` on every response of a route that accepts
  `QUERY`, and `OPTIONS` returning `204` with `Allow`, `Accept-Query` and `Link` (2.2.3);
- every Table T3 status code mapping against `ok`, `error.refused`, the error code's condition and `verdict` (`200`,
  `201` with `Location` on `create`, `202` with `Location` on `async` start, `304` on `If-None-Match`, `400`, `401` with
  `WWW-Authenticate`, `403`, `404`, `405` with `Allow`, `409`, `410` on expired item `id`, `413`, `415`, `422` on value
  refusals and negative verdicts, `429` with `Retry-After` on `LIMITED`, `500`, `501`, `503` with `Retry-After`, `504`),
  `Content-Type: application/json` on 2xx responses, and RFC 9457 `Content-Type: application/problem+json` carrying
  `type`, `title`, `status`, `detail` and the failure envelope on 4xx/5xx responses (3.1, 4.1);
- `GET {base}/{surface}/schema/errors/{CODE}` matching the `schema` entry for every registered error code (5.1.3);
- `Cache-Control: no-store` on operation responses, `Cache-Control` with `max-age` and `ETag` on `schema`, `skills.list`,
  `skills.get` and discovery routes, and `304 Not Modified` on `If-None-Match` (3.5);
- `Link: <...>; rel="next"` on `GET` `list` responses with `meta.page.nextCursor`, and its absence on `QUERY` `list`
  responses (3.2);
- each step of Table T10 in order: invalid credentials (`401`), unknown routes and unauthenticated route-enumeration
  protection (4.3.3), disallowed methods (`405`), body on `GET`/`DELETE` (`400`), missing or wrong `Content-Type`
  (`400`/`415`), malformed or duplicate URL query parameters (`400`), malformed `Idempotency-Key` Structured Field String
  syntax (`400`), oversized body (`413`), malformed JSON (`400`), and argument / carrier validation (`422`);
- `200 OK` with `Content-Type: text/event-stream` and `start`/`event`/`end` SSE events on stream operations, plus
  `application/problem+json` failure responses when a stream refuses before starting (6);
- equality of `GET {base}/{surface}/openapi.json` with the OpenAPI 3.2.1 document derived from the `schema` catalog
  (5.2);
- when checked together with the CLI or MCP binding of the same tool, parity of catalog operation documents (apart from
  `cli`) and response envelopes across reachable operations (`spec/core.md` 3.5).
