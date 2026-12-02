# ATIP 2: MCP Binding (`atip/2`)

Status: **2.0.0-draft**, 2026-12-01. Normative binding for the Model Context Protocol (MCP) transport of
`spec/core.md`.

Contents: 1 Scope, MCP revision and mapping summary · 2 Umbrella tools and request framing · 3 Response framing, step
rendering and exchanges · 4 Outcome, `isError` and framing failures · 5 Discovery, `tools/list`, annotations
and the Skills extension · 6 Streams and progress notifications · 7 Accepted work, the Tasks extension and monitors ·
8 Conformance and checker verification.

---

## 1. Scope, MCP revision and mapping summary

1.1. **Purpose.** This document specifies how an `atip/2` tool exposes operations as a Model Context Protocol (MCP)
server (`mcp` binding): how the catalog's operations are served through three umbrella MCP tools by effect (`read`,
`write`, `destructive`), how `tools/call` carries the `{collection}.{verb}` operation id and the input document and
returns the response envelope in `structuredContent` and `content`, how outcomes map to `isError` and JSON-RPC errors,
what `tools/list` and its annotations are, how guides are served both through `skills.list` / `skills.get` and
through the MCP Skills extension (`io.modelcontextprotocol/skills`), how streams and monitor waits emit
`notifications/progress`, and how accepted work uses the MCP Tasks extension (`io.modelcontextprotocol/tasks`) when the
client declares it and the monitor operation otherwise. In this document, **MCP tool** always denotes the MCP protocol
entry in `tools/list` and `tools/call`, whereas **ATIP tool** (or **the server**) denotes the service claiming `atip/2`
conformance.

1.2. **MCP revision.** This binding is written against MCP `2026-07-28` and no other revision. There is no handshake:
every request carries its protocol version and the client's capabilities in `params._meta` (2.3), `server/discover`
describes the server (5.1.4), and a request of another revision is refused as `2026-07-28` defines (2.3.2). The binding
uses `server/discover`, `tools/list`, `tools/call`, `notifications/progress` (with `progressToken`), `resultType`, the
caching hints `ttlMs` and `cacheScope`, JSON-RPC 2.0 errors, and at L2 the MCP Tasks extension
(`io.modelcontextprotocol/tasks`, 7.2) and the MCP Skills extension (`io.modelcontextprotocol/skills` with `resources`,
5.3). Transport framing (stdio or Streamable HTTP) and HTTP transport headers belong to the MCP library the server uses.
An ATIP MCP server keeps no protocol session state across requests: every context or resource handle is passed
explicitly as a named argument in the input document. Results of `resultType: "input_required"` (multi round-trip
requests), the MCP Events extension, prompts, and requests from the server to the client are not used (2.2.4, 5.3).

1.3. **Summary of MCP mappings.**

| Aspect | Core (`spec/core.md`) | MCP binding | Section |
|---|---|---|---|
| Operation `members.tag` (or root `schema`) | Operation id `[collection "."] verb` | The `operation` member of a call of the MCP tool `write` (the tool of its effect) | 2.1 |
| Collection without verb, unknown operation or wrong effect | `OPERATION_REQUIRED`, `OPERATION_NOT_FOUND`; `INPUT_INVALID` | An ordinary failure result with `isError: true`; the wrong effect is `INPUT_INVALID`, reason `WRONG_TOOL` | 2.1, 4.1 |
| Unknown MCP tool name | `OPERATION_NOT_FOUND` | JSON-RPC error `-32602`, `error.data` set to the ATIP failure envelope | 2.1.2, 4.1 |
| Input document (including `id`, `parent`, query and control arguments) | One JSON object | `params.arguments.arguments` of `tools/call`, beside `params.arguments.operation` | 2.2 |
| Envelope | `{ok, data\|error, meta}` | `result.structuredContent` (the envelope object) and `result.content[0]` (`{type: "text", text: "<compact JSON of the envelope>"}`) | 3.1 |
| Outcome | `ok: true`; `ok: false` | `tools/call` result with `isError: false` (or omitted); `tools/call` result with `isError: true` | 4.1 |
| Stream | `start`, `event`, `end` items | `tools/call` result is the `end` item's `result` envelope; when `progressToken` was given, one `notifications/progress` per `event` item | 6 |
| Accepted work | `async: {monitor}`, `meta.work: {id, state, createdAt, updatedAt}` | When client declares `io.modelcontextprotocol/tasks`: `CreateTaskResult` (`resultType: "task"`) followed by `tasks/get`; otherwise: accepted envelope followed by monitor through `read` | 7 |
| Step `{operation, arguments}` | Transport-free step in `meta.next` | `tools/call` with `name` the effect of the target operation and `arguments: {operation, arguments}` | 3.3 |
| Discovery and guides | `schema`, `skills.list`, `skills.get` | `read` with `{operation: "schema"}` (and `skills.list` / `skills.get` at L2), `tools/list`, the first line of `instructions` in `server/discover`, and at L2 the derived Skills extension (`skills/list`, `skills/get`, `resources/list`, `resources/read`) | 5 |
| Protocol version | — | `io.modelcontextprotocol/protocolVersion` `2026-07-28` in the `_meta` of every request; another version is JSON-RPC error `-32022` | 2.3 |

## 2. Umbrella tools and request framing

### 2.1. Three tools by effect (Table T1)

2.1.1. The server exposes at most three MCP tools, `read`, `write` and `destructive`, whatever the catalog holds. Each
takes `{operation, arguments}`: `operation` is the operation id of `spec/core.md` 4.1.1 (`[collection "."] verb`, the
same string the CLI and HTTP bindings use), and `arguments` is the operation's input document. A tool serves the
operations whose `effect` equals its name; every operation of the MCP catalog, `schema`, `skills.list` and `skills.get`
included (all three are `read`), is reachable through exactly one tool. A catalog of any size costs a host at most the
three tool entries, each naming its operations once in an `enum` (5.2.1). One MCP tool per operation and per-domain
wrappers are prohibited.

2.1.2. A `tools/call` that carries the protocol fields of 2.3 is resolved in this order, and the first failure answers:

1. `params.name` is none of `read`, `write`, `destructive`: a JSON-RPC error of code `-32602` (`Invalid params`) whose
   `error.data` is the ATIP failure envelope with `error.code: "OPERATION_NOT_FOUND"`, `error.refused: true` and
   `error.expected` listing the three tool names. A collection name or an operation id given as the tool name is such a
   name.
2. `params.arguments.operation` is missing or is not a string: a tool result with `isError: true` and a failure
   envelope `INPUT_INVALID`, reason `MISSING_ARGUMENT` or `INVALID_VALUE`, `field` `"/operation"`.
3. `operation` is not in the MCP catalog, or names a collection without a verb: a tool result with `isError: true` and
   an ordinary failure envelope, `OPERATION_NOT_FOUND` or `OPERATION_REQUIRED`, `error.refused: true`, `error.expected`
   listing the ids valid at that position (`spec/core.md` 4.1.2). `meta.operation` is omitted on `OPERATION_NOT_FOUND`;
   on `OPERATION_REQUIRED` it is the name of the collection (`spec/core.md` 5.6).
4. The operation's `effect` is not the tool's name: the refusal of 2.1.3.
5. `params.arguments.arguments`, serialised as compact UTF-8 JSON (`{}` when it is omitted), is longer than the
   operation's `input.maxBytes`: a tool result with `isError: true` and a failure envelope `INPUT_TOO_LARGE`, reason
   `TOO_MANY_BYTES`, `field` `""`, `meta.operation` the operation (`spec/core.md` 14.5). As on HTTP (`spec/binding-http.md`
   Table T10 step 9), the size is judged once the operation resolved and before the input document is read.
6. `arguments` that is present and not an object is refused with `NOT_OBJECT` (2.2.1).
7. The operation runs: the input document is validated against the operation's `Input` schema, the dot-segment and R2
   rules on `id` and `parent`, the query profile rules of `spec/annex-query.md`, and the rules of `spec/core.md` 4.4,
   with the pointers of the input document.

2.1.3. **Wrong tool.** An operation called through the tool of another effect is refused before any other check with
`INPUT_INVALID`, reason `WRONG_TOOL`, `error.refused: true`, `field` `"/operation"`, and `meta.operation` the
operation. This pointer, and the pointers of 2.1.2 step 2, point into the arguments of the tool call and not into the
operation's input document. `error.hint` is the step `{operation, arguments}` of the same operation with the same
`arguments` as given, so that its rendering (3.3) goes through the tool of the right effect, and `hint.text` names that
tool. The arguments are not read before this refusal: the hint repeats them even when they would not validate, has no
`missing`, and the right tool refuses what is wrong in them once the caller follows it (`spec/core.md` 11.2). Nothing
is read or changed. `WRONG_TOOL` is a reason of the MCP binding only (`spec/core.md` 6.4.3).

2.1.4. The split keeps what a host needs to decide a call before it is made: it may allow `read` without asking and ask
its user per call of `destructive`.

### 2.2. `tools/call` request parts (Table T2)

2.2.1. **Arguments.** A caller invokes an operation by sending a JSON-RPC `tools/call` request with `params.name` set to
the tool of the operation's effect and `params.arguments` set to `{operation, arguments}`, where `arguments` is the input
document (`spec/core.md` 4.2). An omitted `arguments` member MUST be accepted as the empty input document `{}`. Any other
value that is not a JSON object (an array, a string, a number, `null`) is refused with `INPUT_INVALID`, reason
`NOT_OBJECT`, `field` `"/arguments"` (a pointer into the tool call's arguments, 2.1.3), and `received` the value unless
it is `null`.

2.2.2. **Reserved and control arguments.** All arguments—including `id`, `parent`, `where`, `sort`, `include`, the six
control arguments (`commit`, `planDigest`, `limit`, `cursor`, `all`, `fields`), and the other reserved arguments
(`dryRun`, `idempotencyKey`, `wait`, `timeout`)—are passed as members of the input document, `params.arguments.arguments`.

2.2.3. **`_meta` and credentials.** Besides the protocol fields of 2.3, the only field of `params._meta` this binding
uses is `progressToken` (when the caller requests progress notifications for a stream or a monitor wait through `read`,
6.2, 7.1). Credentials arrive through the MCP transport's authorization mechanism (or the local process environment over
stdio), never as members of `params.arguments` or of the input document (`spec/core.md` 14.3).

2.2.4. **No mid-call prompts or input-required results.** An ATIP MCP server MUST NOT answer any request with a result
of `resultType: "input_required"`, and MUST NOT send the client a request of its own (such as `elicitation/create`,
`sampling/createMessage` or `roots/list`); missing arguments or uncommitted destructive calls are returned at once in the
tool result envelope (`spec/core.md` 4.4, 7.5).

### 2.3. Protocol fields of every request

2.3.1. **Per-request fields.** Every request the server receives is read as MCP `2026-07-28` reads it, before anything
this binding defines: `params._meta` carries `io.modelcontextprotocol/protocolVersion` and
`io.modelcontextprotocol/clientCapabilities`, which MCP requires on every request, and
`io.modelcontextprotocol/clientInfo`, which it recommends. A request that lacks a required field is malformed and is
answered with the JSON-RPC error `-32602` (`Invalid params`). An `initialize` request, which carries none of them, is
such a request; its error names the supported revision in `error.data` (`{"supported": ["2026-07-28"]}`), as MCP asks
of a server that supports only per-request metadata. The server keeps nothing from one request for the next.

2.3.2. **Another revision.** A request whose `io.modelcontextprotocol/protocolVersion` is not `2026-07-28` is answered
with the JSON-RPC error `-32022` (`UnsupportedProtocolVersion`), `error.data` `{"supported": ["2026-07-28"],
"requested": "<the version asked for>"}`, and is not processed further.

2.3.3. **Methods.** At L0 and L1, the server answers `server/discover` (5.1.4), `tools/list` (5.2) and `tools/call`
(2.1). At L2, the server also answers the methods of the Skills extension and resources (`skills/list`, `skills/get`,
`resources/list`, `resources/templates/list`, `resources/read`, 5.3) and, when the server offers an `async` operation,
the methods of the Tasks extension (`tasks/get`, `tasks/update`, `tasks/cancel`, `subscriptions/listen`, 7.2). Any other
request method is answered with the JSON-RPC error `-32601` (`Method not found`). A notification from the client gets no
answer.

## 3. Response framing, step rendering and exchanges

### 3.1. Structured mode tool result (Table T4)

Every `tools/call` response of an umbrella tool (other than a `CreateTaskResult` when an `async` operation accepts work
for a task-capable client, 7.2) returns a JSON-RPC `result` object carrying the entire ATIP response envelope
(`schema/envelope.schema.json`, `spec/core.md` 5) in two places simultaneously:

1. `result.structuredContent`: the ATIP response envelope as a parsed JSON object (`{ok, data|error, meta}`).
2. `result.content`: an array containing a single text content block
   `[{"type": "text", "text": "<compact UTF-8 JSON of the exact same envelope>"}]`, so that MCP hosts that forward only
   `content` text blocks to the model deliver the full envelope unchanged.

Every result of `tools/call` (except a `CreateTaskResult`, which has `resultType: "task"`, 7.2), `tools/list`,
`server/discover`, `skills/list`, `skills/get`, `resources/list`, `resources/templates/list`, `resources/read`,
`tasks/get`, `tasks/update` and `tasks/cancel` carries `resultType: "complete"`, which MCP `2026-07-28` requires; no
result of this binding ever has `resultType: "input_required"` (2.2.4). `atip/2` defines no member of `result._meta`.
MCP recommends `_meta["io.modelcontextprotocol/serverInfo"]` (the server's name and version) on every result; it is
allowed and carries no `atip/2` meaning.

### 3.2. Preview, commit, paging, field selection and queries (Tables T5, T6)

- **Preview and commit (`spec/core.md` 7.5, Table T5)**: Calling the `destructive` MCP tool without `"commit": true`
  in the input document computes the preview plan, changes nothing, and returns a tool result (`isError: false`,
  `resultType: "complete"`) whose envelope carries `data.planDigest`, `data.effects`, `data.committed: false`, and the
  commit step in `meta.next[0]`. Calling the tool with `"commit": true` and `"planDigest": "…"` in the input document
  commits the plan (`isError: false`, `data.committed: true`) or, if the digest no longer matches, returns a tool result
  with `isError: true` and a failure envelope carrying `PLAN_STALE`. (An MCP host may still ask its human user for
  approval before invoking a tool marked with `annotations.destructiveHint: true`, which is every call of `destructive`,
  the preview included.)
- **Paging, field selection and queries (`spec/core.md` 8, Table T6)**: `"limit"`, `"cursor"`, `"all"`, `"fields"`
  (`["a", "b.c"]`), `"where"`, `"sort"` and `"include"` are members of the input document `params.arguments.arguments`.
  On a `list` operation, `data` is `{"items": [...]}` and the envelope in `structuredContent` carries `meta.page`,
  `meta.fields` and the next-page step in `meta.next`. MCP's own top-level `result.nextCursor` belongs exclusively to
  MCP list methods (`tools/list`, `resources/list`, `skills/list`) and is never set on a `tools/call` result. A bad
  cursor (`CURSOR_INVALID`, `field` `"/cursor"`) returns a tool result with `isError: true`.

### 3.3. Rendering a step `{operation, arguments}` to an MCP call (Table T9)

A caller renders a core step `{operation, arguments}` into an MCP `tools/call` request by setting:

- `params.name`: the `effect` of the target operation (`read`, `write` or `destructive`, from the catalog tree or from
  the tool of the call that produced the step);
- `params.arguments`: `{"operation": <operation>, "arguments": <arguments>}`, with `arguments` `{}` when the step has
  none.

The rendering of a `WRONG_TOOL` hint therefore goes through the right tool without a second lookup.

## 4. Outcome, `isError` and framing failures

### 4.1. Outcome mapping (Table T3)

For every call of an umbrella tool, the outcome is returned as a JSON-RPC `result` (never a JSON-RPC protocol `error`)
so that the model receives the structured ATIP failure envelope and can self-correct using `error.code`, `error.field`,
`error.expected`, `error.hint` and `meta.next`:

| Outcome, condition or core code | `ok` | `error.refused` | MCP response |
|---|---|---|---|
| Success (`ok: true`, including preview, dry run, and monitor without `wait`) | `true` | — | JSON-RPC `result` (`resultType: "complete"`) with `isError: false` (or `isError` omitted), `structuredContent` and `content[0].text` holding the success envelope |
| Accepted async start (`ok: true`, `async` operation, 7) | `true` | — | When client declared `io.modelcontextprotocol/tasks`: `CreateTaskResult` (`resultType: "task"`, 7.2); otherwise: JSON-RPC `result` (`resultType: "complete"`) with `isError: false` and the accepted envelope |
| Any failure of a call of an umbrella tool, a wrong tool (`WRONG_TOOL`) and an unknown or missing operation included (`INVALID`, `REQUIRED`, `NOT_FOUND`, `EXISTS`, `CONFLICT`, `STALE`, `EXPIRED`, `DENIED`, `UNSUPPORTED`, `TOO_LARGE`, `LIMITED`, `CORRUPT`, `UNAVAILABLE`, `FAILED`, `INCOMPLETE`, `TIMEOUT`, `INTERNAL`, `UNVERIFIABLE`, `INPUT_TOO_LARGE`, `PLAN_STALE`, `CURSOR_INVALID`, `IDEMPOTENCY_KEY_CONFLICT`) | `false` | `true` or `false` (per condition) | JSON-RPC `result` (`resultType: "complete"`) with `isError: true`, `structuredContent` and `content[0].text` holding the failure envelope |
| `AUTHENTICATION_REQUIRED` | `false` | `true` | Over stdio (or when handled inside `tools/call`): JSON-RPC `result` with `isError: true` and the failure envelope; over HTTP transport: as MCP HTTP authorization specifies (HTTP 401 with `WWW-Authenticate` and the failure envelope) |
| `params.name` is none of the three tool names (2.1.2) | `false` | `true` | JSON-RPC `error` with `code: -32602` (`Invalid params`) and `error.data` set to the ATIP failure envelope (`OPERATION_NOT_FOUND`) |

`isError` is `true` if and only if `ok` is `false` (the `verdict` registry member does not change `isError`). Because
`isError: true` is set for both refusals (`error.refused: true`) and failures after work started
(`error.refused: false`), an MCP caller inspects `structuredContent.error.refused` to know whether state may have
changed.

### 4.2. Framing failures (Table T10)

| Situation | MCP response |
|---|---|
| Invalid JSON or malformed JSON-RPC frame | JSON-RPC `error` `-32700` (`Parse error`) or `-32600` (`Invalid Request`), from the MCP transport layer |
| `params._meta` lacks `io.modelcontextprotocol/protocolVersion` or `io.modelcontextprotocol/clientCapabilities` (an `initialize` request among them) | JSON-RPC `error` `-32602` (`Invalid params`), 2.3.1 |
| `io.modelcontextprotocol/protocolVersion` is not `2026-07-28` | JSON-RPC `error` `-32022`, `error.data` `{supported: ["2026-07-28"], requested}` (2.3.2) |
| An unsupported JSON-RPC method (2.3.3) | JSON-RPC `error` `-32601` (`Method not found`) |
| A task method called by a client whose request capabilities do not declare `io.modelcontextprotocol/tasks` (7.2.4) | JSON-RPC `error` `-32021`, `error.data` `{"requiredCapabilities": {"extensions": {"io.modelcontextprotocol/tasks": {}}}}` |
| `tasks/get`, `tasks/update` or `tasks/cancel` with an unknown, expired or foreign `taskId`; `skills/get` or `resources/read` with an unknown URI | JSON-RPC `error` `-32602` (`Invalid params`) |
| `params.name` none of `read`, `write`, `destructive` in `tools/call` | JSON-RPC `error` `-32602` (`Invalid params`), `error.data` holding the ATIP failure envelope (`OPERATION_NOT_FOUND`) |
| `params.arguments.operation` missing or not a string; an unknown operation or a collection without a verb; the tool of another effect | `tools/call` result with `isError: true` and failure envelope (`INPUT_INVALID` with `MISSING_ARGUMENT` or `INVALID_VALUE`; `OPERATION_NOT_FOUND`; `OPERATION_REQUIRED`; `INPUT_INVALID` with `WRONG_TOOL`, 2.1) |
| The serialised input document exceeds `input.maxBytes` | `tools/call` result with `isError: true` and failure envelope (`INPUT_TOO_LARGE`, reason `TOO_MANY_BYTES`, `field` `""`) |
| `params.arguments.arguments` is present and is not a JSON object | `tools/call` result with `isError: true` and failure envelope (`INPUT_INVALID`, reason `NOT_OBJECT`, `field` `"/arguments"`, `received` unless the value is `null`) |
| The input document fails `Input` schema (`UNKNOWN_ARGUMENT`, `MISSING_ARGUMENT`, `INVALID_VALUE`), the dot-segment / R2 rules on `id`/`parent`, the query profile (`spec/annex-query.md`), `constraints` (`CONSTRAINT`) or `validators` | `tools/call` result with `isError: true` and failure envelope (`INPUT_INVALID`, `INPUT_TOO_LARGE` `TOO_COMPLEX`, or declared code, with JSON Pointer in `error.field`) |
| Unhandled crash before an envelope can be built | JSON-RPC `error` `-32603` (`Internal error`) |

## 5. Discovery, `tools/list`, annotations and the Skills extension

### 5.1. Authoritative discovery (`read` with `schema`, `skills.list` and `skills.get`, Table T11)

5.1.1. At L1, the server serves the `schema` operation (`spec/core.md` 12.1) through `read`: `tools/call` with
`name: "read"` and `arguments: {"operation": "schema", "arguments": {…}}`. Its `tree` answer has `data.binding: "mcp"`.
In the MCP catalog:

- When the MCP server runs over a remote transport (such as Streamable HTTP) where server and caller do not share a file
  system, every operation with a `valueType: "path"` argument is omitted; when the MCP server runs locally over stdio,
  operations with `valueType: "path"` arguments are served as in the CLI catalog (`spec/core.md` 12.2.2).
- No argument carries a `cli` member, and no operation or output carries `input.batch`, `input.maxItems`,
  `output.batch`, `kind: "artifact"` or `mediaType` (`spec/annex-design.md` S2 rule 16).
- `schema` (and `skills.list` and `skills.get` at L2) are included in `tree.operations` (and `skills` in
  `tree.collections` at L2) with their own documents and `schemas` answers.

5.1.2. At L2, the guide operations `skills.list` and `skills.get` (`spec/core.md` 12.8) are served through `read` as
`{"operation": "skills.list", "arguments": {…}}` and `{"operation": "skills.get", "arguments": {"id": "<name>", …}}`.

5.1.3. **Server `instructions` pointer.** At L1, the first line of the `instructions` the server answers to
`server/discover` (5.1.4) MUST point at `read` with `{"operation":"schema"}` (and at L2 MUST also name `skills.list` and
`skills.get`) so that an agent connected to the server knows to discover operations through `schema`, never through
`tools/list`.

5.1.4. **`server/discover`.** The server answers `server/discover` (a request with only the protocol fields of 2.3 in
its params) with a result that has `resultType: "complete"`, `supportedVersions: ["2026-07-28"]`, `capabilities`, the
`instructions` of 5.1.3, `_meta["io.modelcontextprotocol/serverInfo"]` (the tool's name and version), and the caching
hints MCP requires of it (`cacheScope: "public"`, since the result names no caller, and `ttlMs`, an integer of at least
`0` chosen by the deployment):

- At L1, `capabilities` holds `tools: {}` (the list is that of the catalog the server serves, which does not change while
  the server runs, so there is no `listChanged`).
- At L2, `capabilities` also declares `resources: {}` and `extensions: {"io.modelcontextprotocol/skills": {}}` (5.3),
  and, when the catalog contains at least one `async` operation,
  `"io.modelcontextprotocol/tasks": {}` in `capabilities.extensions` (7.2).

### 5.2. `tools/list` and tool annotations (Table T11)

5.2.1. `tools/list` is derived from the tree that `schema` answers to the caller of `tools/list` (`spec/core.md` 12.2.1,
12.2.2). It holds one entry for each of `read`, `write` and `destructive` that has at least one operation in that
tree's `operations` whose `effect` is its name, in the order `read`, `write`, `destructive`; a tool with no operation of
its effect is not listed, because an `enum` is never empty. A deployment that omits operations from `schema` for a
caller omits them from the `enum` of that caller too, so that the list never names an id `schema` hides. Every entry
has:

1. `name`: `read`, `write` or `destructive`.
2. `description`: one or two lines that name the tool, say which operations it runs and tell the caller to call `read`
   with `{"operation":"schema"}` to discover the operations: `read: run an operation that only reads. Call read with
   {"operation":"schema"} to discover the operations.` (`write`: `run an operation that writes`; `destructive`: `run an
   operation that deletes or rewrites data; without commit it only previews`). The description does not list the
   operations: the `enum` of `inputSchema` does.
3. `inputSchema`, the same for all listed tools but for the `enum`:
   `{"type": "object", "required": ["operation"], "additionalProperties": false, "properties": {"operation": {"type":
   "string", "enum": [<ids>], "x-mcp-header": "Operation"}, "arguments": {"type": "object"}}}`. `<ids>` are the
   operation ids, in the order of `tree.operations`, of the entries whose `effect` is the tool's name (`schema`,
   `skills.list` and `skills.get` among the `read` ones); the `enum` is the only statement of the valid values, so
   `operation` has neither `maxLength` nor `pattern`. The `"x-mcp-header": "Operation"` annotation causes Streamable
   HTTP clients to mirror `operation` into the HTTP request header `Mcp-Param-Operation` so that HTTP intermediaries and
   gateways can inspect or route by operation name without parsing the JSON-RPC body. The `enum` does not change what a
   tool answers: an `operation` outside it, or one of another effect, is refused as 2.1.2 says (`OPERATION_NOT_FOUND`,
   `OPERATION_REQUIRED`, `WRONG_TOOL`), and `params.name` is resolved among the three names whether the tool is listed
   or not.
4. `outputSchema`, the same for all listed tools, the minimal envelope shape:
   `{"type": "object", "required": ["ok", "meta"], "properties": {"ok": {"type": "boolean"}}}`. Every success and
   failure envelope conforms to it, while the detailed output schemas are discovered via `schema` (`schemas: true`).
5. `annotations`, by Table T3b.
6. Neither `title` nor `execution`.

The result of `tools/list` has `resultType: "complete"`, no `nextCursor` (the tools are one page), and the caching
hints MCP requires of it: `cacheScope`, which is `"public"` when the server answers the same list to every caller and
`"private"` when the list depends on the caller (the two values MCP `2026-07-28` allows), and `ttlMs`, an integer of at
least `0` chosen by the deployment as for `server/discover` (5.1.4). A cached list must not outlive the catalog it was
derived from, so a deployment that can change its catalog without restarting its clients picks a `ttlMs` no longer than
it is willing to serve a stale `enum`.

5.2.2. **Annotations (Table T3b).**

| Tool | `readOnlyHint` | `destructiveHint` | `idempotentHint` |
|---|---|---|---|
| `read` | `true` | Omitted | Omitted |
| `write` | `false` | `false` | `false` |
| `destructive` | `false` | `true` | `false` |

`idempotentHint` is `false` because one tool carries operations of every idempotency class (`spec/core.md` 7.3); the
class of an operation is in its operation document. `openWorldHint` is never emitted: MCP's default (`true`) is the
conservative assumption.

### 5.3. Guides through the MCP Skills extension (`io.modelcontextprotocol/skills`)

At L2, in addition to serving `skills.list` and `skills.get` through `read` (`spec/core.md` 12.8), the server MUST
expose the same guides as a derived surface through the MCP Skills extension (`io.modelcontextprotocol/skills`) and MCP
`resources`:

1. **Capabilities.** `server/discover` declares `resources: {}` and
   `extensions: {"io.modelcontextprotocol/skills": {}}` (with no `directoryRead`).
2. **Skill URIs and `SKILL.md` content.** Each guide with `id: "<name>"` (`^[a-z][a-z0-9]*(-[a-z0-9]+)*$`, at most 64
   characters) and `description` (1 to 1,024 characters) corresponds to a skill directory `skill://<name>` whose primary
   file is `skill://<name>/SKILL.md`. The content of `skill://<name>/SKILL.md` is:
   ```markdown
   ---
   name: <name>
   description: <description>
   ---

   <data.text of skills.get for this guide>
   ```
   The YAML frontmatter contains only `name` and `description` (no `allowed-tools`, `license`, `compatibility` or
   `metadata`). If the guide has extended material when `skills.get` is called with `full: true`, that full text is
   served as a second file at `skill://<name>/references/full.md`.
3. **Static resource manifest.** For each guide, its `resources` manifest in `skills/list` and `skills/get` is a static
   array (never `"dynamic"`): one entry `{uri, digest, size}` per file (`skill://<name>/SKILL.md`, and
   `skill://<name>/references/full.md` when present), where `size` is the UTF-8 byte length of the file and `digest` is
   `"sha256:"` followed by 64 lowercase hexadecimal characters of the SHA-256 over the file's raw UTF-8 bytes.
4. **`skills/list` and `skills/get`.**
   - `skills/list` returns `resultType: "complete"`, `ttlMs`, `cacheScope` (`"public"` when guides are identical for all
     callers), and `skills`: one entry `{uri: "skill://<name>", frontmatter: {name, description}, resources}` per guide
     in catalog order, in a single page (no `nextCursor`).
   - `skills/get` returns `resultType: "complete"` and the matching skill entry for `params.uri` (`"skill://<name>"`); an
     unknown URI is refused with the JSON-RPC error `-32602` (`Invalid params`).
5. **`resources/list`, `resources/templates/list` and `resources/read`.**
   - `resources/list` returns `resultType: "complete"`, `ttlMs`, `cacheScope`, and `resources`: one entry
     `{uri, name, description, mimeType: "text/markdown"}` for every file of every guide (for `SKILL.md`, `name` and
     `description` equal the frontmatter's), and nothing else.
   - `resources/templates/list` returns `resultType: "complete"` and `resourceTemplates: []`.
   - `resources/read` returns `resultType: "complete"` and `contents: [{uri, mimeType: "text/markdown", text}]` for a
     known guide file URI, or the JSON-RPC error `-32602` (`Invalid params`) for an unknown URI.

The catalog is not exposed as MCP resources, and MCP prompts (`prompts/list`, `prompts/get`) are not served.

## 6. Streams and progress notifications

6.1. **Result envelope (Table T8).** MCP `tools/call` has no streaming result frame of its own. When a caller invokes an
operation with a `stream` output (`spec/core.md` 10) over MCP, the `tools/call` response is returned when the stream
finishes and carries the `end` item's `result` envelope in `structuredContent` and `content[0].text`, with `isError`
set from `result.ok` (`false` when `result.ok` is `true`, `true` when `result.ok` is `false`). If the operation refuses
before the stream starts (`error.refused: true`), `tools/call` returns that failure envelope immediately with
`isError: true`.

6.2. **Progress notifications (`notifications/progress`, Table T8).** When the caller supplies
`params._meta.progressToken` on a `tools/call` to a stream operation, the server MUST emit one JSON-RPC
`notifications/progress` notification for each stream `event` item in order before sending the final `tools/call`
response:

- `params.progressToken`: the caller's `progressToken`;
- `params.progress`: the 1-based event count (`1`, `2`, …), strictly increasing;
- `params.message`: the `event` item's `data` serialised as compact UTF-8 JSON.

When `params._meta.progressToken` is absent, the server emits no `notifications/progress` notifications and returns the
`end` item's `result` envelope when the stream completes.

## 7. Accepted work, the Tasks extension and monitors

### 7.1. Starting and monitoring accepted work without the Tasks extension (Table T7)

When a client invokes an operation that declares `async: {monitor: "<operation_id>"}` (`spec/core.md` 9.1) and the
request's `params._meta["io.modelcontextprotocol/clientCapabilities"].extensions` does **not** declare
`"io.modelcontextprotocol/tasks"`:

- The start call returns a normal tool result (`resultType: "complete"`, `isError: false`) whose envelope in
  `structuredContent` and `content[0].text` carries `ok: true`,
  `meta.work: {id, state: "working", createdAt, updatedAt}`, and `meta.next[0]` pointing to the monitor operation with
  `"wait": true`.
- Calling the monitor operation through `read` without `"wait": true` returns `isError: false` in every work state
  (`working`, `done`, `failed`, `cancelled`), reporting the state in `meta.work.state`.
- Calling the monitor operation through `read` with `"wait": true` (and optional `"timeout": "<DURATION>"`) holds the
  call until the work reaches a terminal state or `timeout` elapses. While waiting, if the caller passed
  `params._meta.progressToken`, the server MAY emit `notifications/progress` notifications with that token and
  non-decreasing `progress`. When the wait finishes:
  - if `state` is `"done"`, it returns `isError: false` with the work's report in `data`;
  - if `state` is `"failed"` or `"cancelled"`, it returns `isError: true` with the tool's `<SUBJECT>_FAILED` or
    `<SUBJECT>_INCOMPLETE` code (`refused: false`);
  - if time ran out while still `"working"`, it returns `isError: true` with the tool's `<SUBJECT>_TIMEOUT` code
    (`refused: false`, `retryable: true`, `meta.work.state: "working"`, and `meta.next[0]` repeating the wait step).
- An unknown work id on the monitor operation returns `isError: true` with the tool's `<SUBJECT>_NOT_FOUND` code
  (`refused: true`).

### 7.2. The MCP Tasks extension (`io.modelcontextprotocol/tasks`)

7.2.1. **Negotiation and when a task is returned.** An L2 server whose catalog includes at least one operation with
`async` MUST advertise `"io.modelcontextprotocol/tasks": {}` under `capabilities.extensions` in `server/discover`
(5.1.4), and MUST issue unguessable `meta.work.id` identifiers with high entropy. Because the Tasks extension forbids
returning a task to a client that did not declare the extension on that request, the response to a `tools/call` on an
`async` operation depends on `params._meta["io.modelcontextprotocol/clientCapabilities"].extensions`:

| The `tools/call` request | Client declared `io.modelcontextprotocol/tasks` | Client did not declare `io.modelcontextprotocol/tasks` |
|---|---|---|
| `async` operation that accepted the work | `CreateTaskResult` (`resultType: "task"`, 7.2.2), sent only after the task is durably created so `tasks/get` resolves immediately | Ordinary `CallToolResult` (`resultType: "complete"`, `isError: false`) with the accepted envelope (7.1) |
| `async` operation that refused or failed before accepting work (input error, auth, conflict, `LIMITED`, etc.) | Ordinary `CallToolResult` (`resultType: "complete"`, `isError: true`) with the failure envelope (no task exists) | Ordinary `CallToolResult` (`resultType: "complete"`, `isError: true`) with the failure envelope |
| Preview (`commit` absent) or `dryRun: true` of an `async` operation | Ordinary `CallToolResult` (`resultType: "complete"`, `isError: false`) with the preview or dry-run envelope | Ordinary `CallToolResult` (`resultType: "complete"`, `isError: false`) with the preview or dry-run envelope |
| Any non-`async` operation, including calling the monitor operation directly through `read` | Ordinary `CallToolResult` (`resultType: "complete"`) | Ordinary `CallToolResult` (`resultType: "complete"`) |

Because every `async` operation can also be followed through its monitor operation (7.1), a server never refuses a
`tools/call` with `-32021`.

7.2.2. **Task object representation.** A `CreateTaskResult` (on `tools/call`) and a `GetTaskResult` (on `tasks/get`)
carry these members derived from `meta.work` (`spec/core.md` 9.1, 9.2):

| Task member | Value | Source |
|---|---|---|
| `resultType` | `"task"` on `CreateTaskResult`; `"complete"` on `tasks/get`, `tasks/update` and `tasks/cancel` | Tasks extension |
| `taskId` | `meta.work.id` | `meta.work.id` (scoped to the authenticated caller, `spec/core.md` 14.4). A `taskId` names no operation, so a tool whose catalog names more than one monitor MUST issue work ids that are unique across them; the server finds the work by its id among the monitors |
| `status` | `"working"`, `"completed"` or `"cancelled"` (`"failed"` only if an unhandled crash prevents building an envelope) | Mapped from `meta.work.state` by 7.2.3 |
| `createdAt` | `meta.work.createdAt` (RFC 3339 / ISO 8601) | `meta.work.createdAt` |
| `lastUpdatedAt` | `meta.work.updatedAt` (RFC 3339 / ISO 8601) | `meta.work.updatedAt` |
| `ttlMs` | Integer retention duration in milliseconds from creation, or `null` | Deployment setting |
| `pollIntervalMs` | OPTIONAL positive integer polling interval in milliseconds | Deployment setting (omitted if unset) |
| `statusMessage` | Omitted | — |
| `result` | Present if and only if `status` is `"completed"` | The `CallToolResult` of the monitor operation (7.2.3) |
| `error` | Present if and only if `status` is `"failed"` | JSON-RPC error `-32603` |

7.2.3. **Mapping `meta.work.state` to task `status` and `result`.**

| `meta.work.state` | Task `status` | `result` / `error` on the task object |
|---|---|---|
| `"working"` | `"working"` | Neither `result` nor `error` |
| `"done"` | `"completed"` | `result`: the monitor operation's `CallToolResult` (`content: [{type: "text", text: "<compact JSON>"}]`, `structuredContent`: the monitor's success envelope with `ok: true`, `meta.operation: "<monitor>"`, `meta.work.state: "done"`, `isError: false`) |
| `"failed"` | `"completed"` | `result`: the monitor operation's `CallToolResult` with `wait: true` (`content: [{type: "text", text: "<compact JSON>"}]`, `structuredContent`: the monitor's failure envelope with `ok: false`, the tool's `<SUBJECT>_FAILED` code, `meta.operation: "<monitor>"`, `meta.work.state: "failed"`, `isError: true`). The Tasks extension reserves `status: "failed"` for JSON-RPC protocol errors, never for tool results with `isError: true`. |
| `"cancelled"` | `"cancelled"` | Neither `result` nor `error` |
| Unhandled crash where no envelope can be built | `"failed"` | `error`: JSON-RPC error `-32603` |

A task's `status` is never `"input_required"` (2.2.4). Progress notifications (`notifications/progress`) are not sent
on tasks.

The nested `result` has the members of the monitor operation's `CallToolResult` (`content`, `structuredContent`,
`isError`) and no `resultType`: `resultType` is a member of the `tasks/get` result itself, as in every example of the
Tasks extension, whose text does not say whether the nested object repeats it. A client ignores a `resultType` it finds
inside the nested `result`.

7.2.4. **Task methods (`tasks/get`, `tasks/update`, `tasks/cancel`, `subscriptions/listen`).**

- If the client did not declare `"io.modelcontextprotocol/tasks"` in `params._meta["io.modelcontextprotocol/clientCapabilities"].extensions`
  on the request, any call to `tasks/get`, `tasks/update`, `tasks/cancel` or `subscriptions/listen` (with `taskIds`) MUST
  be refused with the JSON-RPC error `-32021` and
  `error.data: {"requiredCapabilities": {"extensions": {"io.modelcontextprotocol/tasks": {}}}}`.
- **Finding the work.** A `taskId` is the work of the monitor whose answer carries `meta.work` with `meta.work.id`
  equal to it (`spec/core.md` 9.2); no other answer of a monitor identifies a task. In particular, a refusal does not,
  whatever its code.
- If `params.taskId` on `tasks/get`, `tasks/update` or `tasks/cancel` is unknown, has lapsed, or belongs to another
  authenticated caller (`spec/core.md` 14.4), the server MUST respond with the JSON-RPC error `-32602`
  (`Invalid params`). (On Streamable HTTP, clients mirror `taskId` in the `Mcp-Name` header for routing.) A monitor
  says that an id is not a work the caller may see with a refusal whose condition is `NOT_FOUND`, `EXPIRED` or
  `DENIED`, or `INVALID` with `field` `"/id"`; when every monitor answers so, the task is unknown. When a monitor
  answers without `meta.work` in any other way (`UNAVAILABLE`, `LIMITED`, `INTERNAL`), the server could not look: it
  MUST respond with the JSON-RPC error `-32603` (`Internal error`) and never report the task as unknown.
- For a valid `taskId` visible to the caller:
  - `tasks/get` returns the task object in its current status (7.2.2) with `resultType: "complete"`.
  - `tasks/update` ignores any `inputResponses` (since `input_required` is never entered) and returns the empty
    acknowledgement `{"resultType": "complete"}` without changing state.
  - `tasks/cancel` initiates cooperative cancellation when the tool supports cancelling that work and returns the empty
    acknowledgement `{"resultType": "complete"}`.
  - `subscriptions/listen` with `notifications.taskIds` (the filter field the Tasks extension adds to the
    subscription filter of MCP `2026-07-28`) is answered as MCP defines the subscription stream, with no task id
    subscribed, because the server emits no `notifications/tasks` push notifications in `2.0` (clients poll
    `tasks/get`). The first and only message before the response is the notification
    `notifications/subscriptions/acknowledged`, whose `params.notifications` is `{"taskIds": []}` and whose
    `params._meta` carries `io.modelcontextprotocol/subscriptionId`, the `id` of the request. The server then ends the
    subscription with the graceful closure: the JSON-RPC response to the request, whose result is
    `{"resultType": "complete", "_meta": {"io.modelcontextprotocol/subscriptionId": <id>}}`. The shapes are those of
    the MCP `2026-07-28` pages "Subscriptions" and the Tasks extension schema (`subscriptions/listen`,
    `notifications/subscriptions/acknowledged`, `TaskSubscriptionNotifications`). A task id the request names, known or
    not, is not an error: the acknowledgement lists none.

## 8. Conformance and checker verification

8.1. **Levels on MCP.** An MCP server claims `"ATIP 2.0 MCP L0"`, `"ATIP 2.0 MCP L1"` or `"ATIP 2.0 MCP L2"` as defined
in `spec/core.md` 3.2.

8.2. **What the checker verifies on MCP** (informative; see `approaches/checker.md`). When invoked with
`atip check --bin <BINARY> --binding mcp`, the checker starts the MCP server using the fixture's `serve` entry, runs the
core checks (`spec/core.md` 3.6) through the MCP driver (rendering steps by 3.3), and additionally verifies:

- equality of `tools/list` with the list of 5.2: the entries of the effects that have an operation, in the order `read`,
  `write`, `destructive`, with their `description`, `inputSchema` (including `"x-mcp-header": "Operation"`), the minimal
  `outputSchema`, and Table T3b `annotations`, with no `openWorldHint`, `title` or `execution`, and each `operation`
  an `enum` of exactly the operation ids of that effect in the order of the catalog's `tree.operations`;
- the `server/discover` result of 5.1.4 (including `resources` and `io.modelcontextprotocol/skills` at L2, and
  `io.modelcontextprotocol/tasks` when an `async` operation exists), and the first-line pointer to `read` with
  `{"operation":"schema"}` (and `skills.list` / `skills.get` at L2) in its `instructions` (5.1.3);
- `-32022` with `{supported, requested}` for a request of another revision, and `-32602` (never a result) for an
  `initialize` request or a request missing required `_meta` fields (2.3);
- `resultType: "complete"` on every non-task result, and the caching hints of `tools/list`, `server/discover`,
  `skills/list` and `resources/list` (3.1, 5.2.1, 5.3);
- that each operation of the catalog runs through the tool of its effect and is refused with `WRONG_TOOL` through the
  other two (2.1.3);
- `structuredContent` equal to the ATIP envelope and `content` holding a single text block with the exact same JSON on
  every `tools/call` `CallToolResult` (3.1);
- `isError` false (or omitted) when `ok` is `true`, and `isError: true` when `ok` is `false` (4.1);
- JSON-RPC error `-32602` with the ATIP failure envelope (`OPERATION_NOT_FOUND`) in `error.data` when `tools/call`
  names an unknown MCP tool, and an ordinary failure result for an unknown operation or a collection without a verb
  (2.1.2, 4.2);
- at L2 for an `async` operation: when the driver declares `io.modelcontextprotocol/tasks`, `CreateTaskResult`
  (`resultType: "task"`) on accepted start, plain `CallToolResult` on pre-start refusal or preview/dry-run, `tasks/get`
  driving to `"completed"` (with `isError: false` on `"done"` and `isError: true` on `"failed"`) and `"cancelled"`,
  `-32602` on unknown `taskId`, and `-32021` when task methods are called without declaring the extension; and when the
  driver does not declare the extension, the accepted envelope and monitor operation through `read` (7.1, 7.2);
- at L2 for guides: equality of the derived Skills extension (`skills/list`, `skills/get`, `resources/list`,
  `resources/templates/list`, `resources/read`, static SHA-256 `digest` and `size`, and `SKILL.md` frontmatter and body)
  with `skills.list` and `skills.get` through `read` (5.3);
- `notifications/progress` emitted only when `progressToken` was sent, with strictly increasing `progress` on stream
  operations and compact JSON event data in `message` (6.2);
- absence of `resultType: "input_required"` and server-initiated requests during any call (2.2.4);
- when checked together with the CLI or HTTP binding of the same tool (`--binding cli,mcp`), the parity of
  `spec/core.md` 3.5: equal operation documents for every operation reachable on both once the removals of
  `spec/core.md` 12.2.2 are made, and the same envelope to the same request apart from the values that differ between
  two runs.
