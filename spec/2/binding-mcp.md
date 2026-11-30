# ATIP 2: MCP Binding (`atip/2`)

Status: **2.0.0-draft**, 2026-12-01. Normative binding for the Model Context Protocol (MCP) transport of
`spec/2/core.md`.

Contents: 1 Scope, MCP revisions and mapping summary · 2 Tool names and request framing · 3 Response framing, step
rendering and exchanges · 4 Outcome, `isError` and framing failures · 5 Discovery, `tools/list` derivation and
annotations · 6 Streams and progress notifications · 7 Accepted work and monitors · 8 Conformance and checker
verification.

---

## 1. Scope, MCP revisions and mapping summary

1.1. **Purpose.** This document specifies how an `atip/2` tool exposes operations as a Model Context Protocol (MCP)
server (`mcp` binding): how each operation in the catalog becomes one MCP tool, how `tools/call` carries the input
document and returns the response envelope in `structuredContent` and `content`, how outcomes map to `isError` and
JSON-RPC errors, how `tools/list` and tool annotations are derived mechanically from the `schema` catalog, and how
streams and monitor waits emit `notifications/progress`. In this document, **MCP tool** always denotes the MCP protocol
entry in `tools/list` and `tools/call`, whereas **ATIP tool** (or **the server**) denotes the service claiming `atip/2`
conformance.

1.2. **MCP revision compatibility.** This binding relies only on the MCP members that both MCP `2025-11-25` and MCP
`2026-07-28` define identically: `tools/list`, `tools/call`, `inputSchema`, `outputSchema`, `annotations`,
`structuredContent`, `content`, `isError`, `notifications/progress` (with `progressToken`) and JSON-RPC 2.0 errors.
Transport framing (stdio or Streamable HTTP), session or stateless handshake (`initialize` in `2025-11-25` vs.
per-request metadata in `2026-07-28`), `resultType`, list caching and HTTP transport headers belong to the MCP library
the server uses. An ATIP MCP server keeps no protocol session state across requests: every context or resource handle
is passed explicitly as a named argument in the input document. MCP Tasks, Skills and Events extensions, as well as
server-initiated elicitation and sampling, are not used (2.2.4, 7.2).

1.3. **Summary of MCP mappings.**

| Aspect | Core (`spec/2/core.md`) | MCP binding | Section |
|---|---|---|---|
| Operation `finding_close` | Operation id (`_`-separated words) | One MCP tool with `name: "finding_close"` | 2.1 |
| Group or unknown tool name | `OPERATION_REQUIRED` or `OPERATION_NOT_FOUND` | JSON-RPC error `-32602`, `error.data` set to the ATIP failure envelope | 2.1, 4.1 |
| Input document (including control arguments) | One JSON object | `params.arguments` of `tools/call` | 2.2 |
| Envelope | `{ok, data\|error, meta}` | `result.structuredContent` (the envelope object) and `result.content[0]` (`{type: "text", text: "<compact JSON of the envelope>"}`) | 3.1 |
| Outcome | `ok: true`; `ok: false` | `tools/call` result with `isError: false` (or omitted); `tools/call` result with `isError: true` | 4.1 |
| Stream | `start`, `event`, `end` items | `tools/call` result is the `end` item's `result` envelope; when `progressToken` was given, one `notifications/progress` per `event` item | 6 |
| Step `{operation, arguments}` | Transport-free step in `meta.next` | `tools/call` with `name: operation` and `arguments: arguments` | 3.3 |
| Discovery | `schema`, `skills_show` | MCP tool `schema`, MCP tool `skills_show` (L2), derived `tools/list`, and server `instructions` first line | 5 |

## 2. Tool names and request framing

### 2.1. One MCP tool per operation (Table T1)

2.1.1. Every operation in the MCP catalog is exposed as its own MCP tool whose `name` is the operation id
(`finding_close`, `billing_invoice_send`, `schema`, `skills_show`). Because an operation id matches
`^[a-z][a-z0-9]*(-[a-z0-9]+)*(_[a-z][a-z0-9]*(-[a-z0-9]+)*)*$` and is at most 64 characters (`spec/2/core.md` 4.1.1),
it is a valid tool name in MCP and in every major model tool-calling API. Grouping multiple operations behind one
per-domain MCP tool with an `{op, args}` wrapper is prohibited, because MCP `inputSchema`, `outputSchema` and
`annotations` apply per MCP tool.

2.1.2. Groups in the catalog (`finding`, `skills`) are not runnable operations and MUST NOT appear in `tools/list`. If a
caller sends `tools/call` with `params.name` equal to a group id in the catalog (or `""`), the server responds with a
JSON-RPC error of code `-32602` (`Invalid params`) whose `error.data` is the ATIP failure envelope with
`error.code: "OPERATION_REQUIRED"`, `error.refused: true`, and `error.expected` listing the operations in that group
(or at the root). If `params.name` is not an operation or group in the MCP catalog, the server responds with a JSON-RPC
error of code `-32602` whose `error.data` is the ATIP failure envelope with `error.code: "OPERATION_NOT_FOUND"`,
`error.refused: true`, and `error.expected` listing valid tool names.

### 2.2. `tools/call` request parts (Table T2)

2.2.1. **Arguments.** A caller invokes an operation by sending a JSON-RPC `tools/call` request with `params.name` set to
the operation id and `params.arguments` set to the input document (`spec/2/core.md` 4.2). An omitted `params.arguments`
MUST be accepted as the empty input document `{}`.

2.2.2. **Control and reserved arguments.** All arguments—including the six control arguments (`commit`, `planDigest`,
`limit`, `cursor`, `all`, `fields`) and the other reserved arguments (`dryRun`, `idempotencyKey`, `wait`, `timeout`)—are
passed as members of `params.arguments`.

2.2.3. **`_meta` and credentials.** In `params._meta`, the only field used by this binding is `progressToken` (when the
caller requests progress notifications for a stream or a monitor wait, 6.2, 7.1). Credentials arrive through the MCP
transport's authorization mechanism (or the local process environment over stdio), never as members of
`params.arguments` (`spec/2/core.md` 14.3).

2.2.4. **No mid-call prompts or elicitation.** An ATIP MCP server MUST NOT send MCP `elicitation/create`,
`sampling/createMessage` or any other server-to-client prompt during a `tools/call` request; missing arguments or
uncommitted destructive calls are returned immediately in the tool result envelope (`spec/2/core.md` 4.4, 7.5).

## 3. Response framing, step rendering and exchanges

### 3.1. Structured mode tool result (Table T4)

Every `tools/call` response for a known operation returns a JSON-RPC `result` object carrying the entire ATIP response
envelope (`schema/2/envelope.schema.json`, `spec/2/core.md` 5) in two places simultaneously:

1. `result.structuredContent`: the ATIP response envelope as a parsed JSON object (`{ok, data|error, meta}`).
2. `result.content`: an array containing a single text content block
   `[{"type": "text", "text": "<compact UTF-8 JSON of the exact same envelope>"}]`, so that MCP hosts that forward only
   `content` text blocks to the model deliver the full envelope unchanged.

`result._meta` carries no protocol fields.

### 3.2. Preview, commit, paging and field selection (Tables T5, T6)

- **Preview and commit (`spec/2/core.md` 7.5, Table T5)**: Calling a `destructive` MCP tool without `"commit": true` in
  `arguments` computes the preview plan, changes nothing, and returns a tool result (`isError: false`) whose envelope
  carries `data.planDigest`, `data.effects`, `data.committed: false`, and the commit step in `meta.next[0]`. Calling the
  tool with `"commit": true` and `"planDigest": "…"` in `arguments` commits the plan (`isError: false`,
  `data.committed: true`) or, if the digest no longer matches, returns a tool result with `isError: true` and a failure
  envelope carrying `PLAN_STALE`. (An MCP host may still ask its human user for approval before invoking a tool marked
  with `annotations.destructiveHint: true`, including on the preview call.)
- **Paging and field selection (`spec/2/core.md` 8, Table T6)**: `"limit"`, `"cursor"`, `"all"` and `"fields"`
  (`["a", "b.c"]`) are members of `params.arguments`. The envelope in `structuredContent` carries `meta.page`,
  `meta.fields` and the next-page step in `meta.next`. MCP's own top-level `result.nextCursor` belongs exclusively to
  `tools/list` pagination and is never set on a `tools/call` result. A bad cursor (`CURSOR_INVALID`, `field`
  `"/cursor"`) returns a tool result with `isError: true`.

### 3.3. Rendering a step `{operation, arguments}` to an MCP call (Table T9)

A caller renders a core step `{operation, arguments}` into an MCP `tools/call` request by setting:

- `params.name`: `operation`
- `params.arguments`: `arguments` (or `{}` when `arguments` is omitted)

## 4. Outcome, `isError` and framing failures

### 4.1. Outcome mapping (Table T3)

For every resolved operation, the tool outcome is returned as a JSON-RPC `result` (never a JSON-RPC protocol `error`)
so that the model receives the structured ATIP failure envelope and can self-correct using `error.code`, `error.field`,
`error.hint` and `meta.next`:

| Outcome, condition or core code | `ok` | `error.refused` | MCP response |
|---|---|---|---|
| Success (`ok: true`, including preview, dry run, accepted async work, and monitor without `wait`) | `true` | — | JSON-RPC `result` with `isError: false` (or `isError` omitted), `structuredContent` and `content[0].text` holding the success envelope |
| Any failure of a resolved operation (`INVALID`, `REQUIRED`, `NOT_FOUND`, `EXISTS`, `CONFLICT`, `STALE`, `EXPIRED`, `DENIED`, `UNSUPPORTED`, `TOO_LARGE`, `CORRUPT`, `UNAVAILABLE`, `FAILED`, `INCOMPLETE`, `TIMEOUT`, `INTERNAL`, `UNVERIFIABLE`, `INPUT_TOO_LARGE`, `PLAN_STALE`, `CURSOR_INVALID`, `IDEMPOTENCY_KEY_CONFLICT`) | `false` | `true` or `false` (per condition) | JSON-RPC `result` with `isError: true`, `structuredContent` and `content[0].text` holding the failure envelope |
| `AUTHENTICATION_REQUIRED` | `false` | `true` | Over stdio (or when handled inside `tools/call`): JSON-RPC `result` with `isError: true` and the failure envelope; over HTTP transport: as MCP HTTP authorization specifies (HTTP 401 with `WWW-Authenticate` and the failure envelope) |
| `params.name` is a group id or unknown tool name (2.1.2) | `false` | `true` | JSON-RPC `error` with `code: -32602` (`Invalid params`) and `error.data` set to the ATIP failure envelope (`OPERATION_REQUIRED` or `OPERATION_NOT_FOUND`) |

Because `isError: true` is set for both refusals (`error.refused: true`) and failures after work started
(`error.refused: false`), an MCP caller inspects `structuredContent.error.refused` to know whether state may have
changed.

### 4.2. Framing failures (Table T10)

| Situation | MCP response |
|---|---|
| Invalid JSON or malformed JSON-RPC frame | JSON-RPC `error` `-32700` (`Parse error`) or `-32600` (`Invalid Request`), from the MCP transport layer |
| Unknown `params.name` or group name in `tools/call` | JSON-RPC `error` `-32602` (`Invalid params`), `error.data` holding the ATIP failure envelope (`OPERATION_NOT_FOUND` or `OPERATION_REQUIRED`) |
| Serialised `params.arguments` exceeds `input.maxBytes` | `tools/call` result with `isError: true` and failure envelope (`INPUT_TOO_LARGE`, reason `TOO_MANY_BYTES`, `field` `""`) |
| `params.arguments` is not a JSON object, or fails `Input` schema (`UNKNOWN_ARGUMENT`, `MISSING_ARGUMENT`, `INVALID_VALUE`), `constraints` (`CONSTRAINT`) or `validators` | `tools/call` result with `isError: true` and failure envelope (`INPUT_INVALID` or declared code, with JSON Pointer in `error.field`) |
| Unhandled crash before an envelope can be built | JSON-RPC `error` `-32603` (`Internal error`) |

## 5. Discovery, `tools/list` derivation and annotations

### 5.1. Authoritative discovery (tool `schema` and tool `skills_show`, Table T11)

5.1.1. At L1, the server exposes the `schema` operation (`spec/2/core.md` 12.1) as the MCP tool `schema`, with
`data.binding: "mcp"` in its `tree` answer. In the MCP catalog:

- When the MCP server runs over a remote transport (such as Streamable HTTP) where server and caller do not share a file
  system, every operation with a `valueType: "path"` argument is omitted; when the MCP server runs locally over stdio,
  operations with `valueType: "path"` arguments MAY be included (`spec/2/core.md` 12.2.2).
- No argument carries a `cli` member, and no operation or output carries `input.batch`, `input.maxItems`,
  `output.batch`, `kind: "artifact"` or `mediaType` (`spec/2/annex-design.md` S2 rule 17).
- `schema` (and `skills_show` at L2) are included in `tree.operations` with their own operation documents and `schemas`
  answers.

5.1.2. At L2, the server exposes the guide operation `skills_show` (`spec/2/core.md` 12.8) as the MCP tool
`skills_show`.

5.1.3. **Server `instructions` pointer.** At L1, the first line of the MCP server's `instructions` string MUST name the
tool `schema` (and at L2 MUST also name `skills_show`) so that an agent connected to the server knows to query `schema`
and `skills_show`.

### 5.2. Derived `tools/list` and tool annotations (Table T3b, Table T11)

5.2.1. At L1, `tools/list` is a pure deterministic function of the MCP `schema` catalog, listing every operation in
`tree.operations` (groups excluded, `schema` and `skills_show` included) in the exact order of `tree.operations`:

1. `name`: the operation id (`finding_close`).
2. `description`: the operation's `summary` when `effectNote` is absent, or `summary + "\n" + effectNote` when
   `effectNote` is present.
3. `inputSchema`: the operation's derived `Input` JSON Schema (`spec/2/core.md` 4.2.2, 12.6).
4. `outputSchema`: a JSON Schema
   `{"type": "object", "required": ["ok", "meta"], "properties": {"ok": {"type": "boolean"}, "data": <dataSchema>,
   "error": <ErrorFragment>, "meta": <MetaFragment>}, "$defs": <operationSchemas>}`, where `<dataSchema>` is
   `{"$ref": "#/$defs/<Name>"}` for one report output (or `{"oneOf": [...]}` for several), `<ErrorFragment>` requires
   `["code", "message", "retryable", "refused"]`, `<MetaFragment>` requires `["contract", "contractVersion",
   "schemaVersion", "tool", "toolVersion"]` with `contract: {"const": "atip/2"}`, and `$defs` holds every schema of the
   operation's `schemas` answer except `Input` (with `#/schemas/<X>` rewritten to `#/$defs/<X>`, and `required` removed
   from object cut nodes at and below the records of any output that declares `fields`, `spec/2/annex-fields.md` F5).
5. `annotations`: derived from `effect` and `idempotency` according to Table T3b (5.2.2).
6. Neither `title` nor `execution` is emitted on the `tools/list` entry.

5.2.2. **Derivation of MCP `annotations` (Table T3b).**

| Operation `effect` | `annotations.readOnlyHint` | `annotations.destructiveHint` | `annotations.idempotentHint` |
|---|---|---|---|
| `"read"` | `true` | Omitted | Omitted |
| `"write"` | `false` | `false` | `true` when `idempotency` is `"replay-safe"`, `"content-keyed"` or `"once"`; `false` when `idempotency` is `"appends"` |
| `"destructive"` | `false` | `true` | `true` when `idempotency` is `"replay-safe"`, `"content-keyed"` or `"once"`; `false` when `idempotency` is `"appends"` |

`openWorldHint` is never emitted: the core catalog carries no open/closed-world attribute, and MCP's default (`true`) is
the conservative assumption.

## 6. Streams and progress notifications

6.1. **Result envelope (Table T8).** MCP `tools/call` has no streaming result frame of its own. When a caller invokes an
operation with a `stream` output (`spec/2/core.md` 10) over MCP, the `tools/call` response is returned when the stream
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

## 7. Accepted work and monitors

7.1. **Starting and monitoring accepted work (Table T7).** When an operation that declares
`async: {monitor: "<operation_id>"}` (`spec/2/core.md` 9.1) accepts work over MCP:

- The start call returns a normal tool result (`isError: false`) whose envelope in `structuredContent` carries
  `ok: true`, `meta.work: {id, state: "working"}`, and `meta.next[0]` pointing to the monitor operation with
  `"wait": true`.
- Calling the monitor tool without `"wait": true` returns `isError: false` in every work state (`working`, `done`,
  `failed`, `cancelled`), reporting the state in `meta.work.state`.
- Calling the monitor tool with `"wait": true` (and optional `"timeout": "<DURATION>"`) holds the call until the work
  reaches a terminal state or `timeout` elapses. While waiting, if the caller passed `params._meta.progressToken`, the
  server MAY emit `notifications/progress` notifications with that token and non-decreasing `progress`. When the wait
  finishes:
  - if `state` is `"done"`, it returns `isError: false` with the work's report in `data`;
  - if `state` is `"failed"` or `"cancelled"`, it returns `isError: true` with the tool's `<SUBJECT>_FAILED` or
    `<SUBJECT>_INCOMPLETE` code (`refused: false`);
  - if time ran out while still `"working"`, it returns `isError: true` with the tool's `<SUBJECT>_TIMEOUT` code
    (`refused: false`, `retryable: true`, `meta.work.state: "working"`, and `meta.next[0]` repeating the wait step).
- An unknown work id returns `isError: true` with the tool's `<SUBJECT>_NOT_FOUND` code (`refused: true`).

7.2. **No MCP tasks mapping in 2.0.** Accepted work is not mapped to the MCP Tasks feature or extension in `atip/2` 2.0,
because MCP Tasks changed shape between `2025-11-25` and `2026-07-28`, host support is optional, and MCP Tasks require
the terminal task result to have the schema of the initial tool call rather than the monitor operation's report schema.
Exposing the monitor as an ordinary MCP tool works uniformly across every MCP host.

## 8. Conformance and checker verification

8.1. **Levels on MCP.** An MCP server claims `"ATIP 2.0 MCP L0"`, `"ATIP 2.0 MCP L1"` or `"ATIP 2.0 MCP L2"` as defined
in `spec/2/core.md` 3.2.

8.2. **What the checker verifies on MCP** (informative; see `approaches/checker.md`). When invoked with
`atip check --bin <BINARY> --binding mcp`, the checker starts the MCP server using the fixture's `serve` entry, runs the
core checks (`spec/2/core.md` 3.5) through the MCP driver (rendering steps by 3.3), and additionally verifies:

- equality of `tools/list` with the derivation from the `schema` catalog (tool names, catalog order, `description`,
  `inputSchema`, `outputSchema`, and Table T3b `annotations`, with no `openWorldHint`, `title` or `execution`, 5.2);
- presence of the first-line pointer to `schema` (and `skills_show` at L2) in the server's `instructions` (5.1.3);
- `structuredContent` equal to the ATIP envelope and `content` holding a single text block with the exact same JSON on
  every `tools/call` result (3.1);
- `isError` false (or omitted) when `ok` is `true`, and `isError: true` when `ok` is `false` (4.1);
- JSON-RPC error `-32602` with the ATIP failure envelope (`OPERATION_NOT_FOUND` or `OPERATION_REQUIRED`) in
  `error.data` when `tools/call` names an unknown tool or a group (2.1.2, 4.2);
- `notifications/progress` emitted only when `progressToken` was sent, with strictly increasing `progress` on stream
  operations and compact JSON event data in `message` (6.2);
- absence of server-initiated elicitation, sampling or input prompts during any `tools/call` (2.2.4);
- identical answers with and without an `initialize` handshake when the server supports both MCP `2025-11-25` and
  `2026-07-28`;
- when checked together with the CLI or HTTP binding of the same tool, parity of catalog operation documents (apart from
  `cli`) and response envelopes across reachable operations.
