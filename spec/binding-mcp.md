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

1.2. Moved to `ATIP-0012` 1.1.

1.3. **Summary of MCP mappings.**

| Aspect | Core (`spec/core.md`) | MCP binding | Section |
|---|---|---|---|
| Operation `members.tag` (or root `schema`) | Operation id `[collection "."] verb` | The `operation` member of a call of the MCP tool `write` (the tool of its effect) | ATIP-0040 1 |
| Collection without verb, unknown operation or wrong effect | `OPERATION_REQUIRED`, `OPERATION_NOT_FOUND`; `INPUT_INVALID` | An ordinary failure result with `isError: true`; the wrong effect is `INPUT_INVALID`, reason `WRONG_TOOL` | ATIP-0039 1.1, ATIP-0040 1.4, ATIP-0013 3 |
| Unknown MCP tool name | `OPERATION_NOT_FOUND` | JSON-RPC error `-32602`, `error.data` set to the ATIP failure envelope | ATIP-0039 1.1, ATIP-0013 3 |
| Input document (including `id`, `parent`, query and control arguments) | One JSON object | `params.arguments.arguments` of `tools/call`, beside `params.arguments.operation` | ATIP-0039 2 |
| Envelope | `{ok, data\|error, meta}` | `result.structuredContent` (the envelope object) and `result.content[0]` (`{type: "text", text: "<compact JSON of the envelope>"}`) | ATIP-0013 1 |
| Outcome | `ok: true`; `ok: false` | `tools/call` result with `isError: false` (or omitted); `tools/call` result with `isError: true` | ATIP-0013 3 |
| Stream | `start`, `event`, `end` items | `tools/call` result is the `end` item's `result` envelope; when `progressToken` was given, one `notifications/progress` per `event` item | 6 |
| Accepted work | `async: {monitor}`, `meta.work: {id, state, createdAt, updatedAt}` | When client declares `io.modelcontextprotocol/tasks`: `CreateTaskResult` (`resultType: "task"`) followed by `tasks/get`; otherwise: accepted envelope followed by monitor through `read` | 7 |
| Step `{operation, arguments}` | Transport-free step in `meta.next` | `tools/call` with `name` the effect of the target operation and `arguments: {operation, arguments}` | ATIP-0040 2 |
| Discovery and guides | `schema`, `skills.list`, `skills.get` | `read` with `{operation: "schema"}` (and `skills.list` / `skills.get` at L2), `tools/list`, the first line of `instructions` in `server/discover`, and at L2 the derived Skills extension (`skills/list`, `skills/get`, `resources/list`, `resources/read`) | 5 |
| Protocol version | — | `io.modelcontextprotocol/protocolVersion` `2026-07-28` in the `_meta` of every request; another version is JSON-RPC error `-32022` | ATIP-0012 2 |

## 2. Umbrella tools and request framing

### 2.1. Three tools by effect

2.1.1. Moved to `ATIP-0040` 1.1.

2.1.2. Moved to `ATIP-0039` 1.1, but for steps 1 and 4, which are in `ATIP-0040` 1.2 and 1.3.

2.1.3. Moved to `ATIP-0040` 1.4.

2.1.4. Moved to `ATIP-0040` 1.6.

### 2.2. `tools/call` request parts

2.2.1. Moved to `ATIP-0039` 2.1.

2.2.2. Moved to `ATIP-0039` 2.2.

2.2.3. Moved to `ATIP-0039` 2.3.

2.2.4. Moved to `ATIP-0039` 2.4.

### 2.3. Protocol fields of every request

Moved to `ATIP-0012` 2.

## 3. Response framing, step rendering and exchanges

### 3.1. Structured mode tool result

Moved to `ATIP-0013` 1.

### 3.2. Preview, commit, paging, field selection and queries

Moved to `ATIP-0013` 2.

### 3.3. Rendering a step `{operation, arguments}` to an MCP call

Moved to `ATIP-0040` 2.

## 4. Outcome, `isError` and framing failures

### 4.1. Outcome mapping

Moved to `ATIP-0013` 3.

### 4.2. Framing failures (Table T10)

The rows for the JSON-RPC errors of a malformed request (`-32700`, `-32600`, `-32602` for missing protocol fields, `-32022`, `-32601`, `-32603`) moved to `ATIP-0012` 2.4, and the five rows that answer a `tools/call` (`params.name`, `params.arguments.operation`, `input.maxBytes`, `params.arguments.arguments` that is not an object, the input document that fails) to `ATIP-0039` 3; the other rows stay here.

| Situation | MCP response |
|---|---|
| A task method called by a client whose request capabilities do not declare `io.modelcontextprotocol/tasks` (7.2.4) | JSON-RPC `error` `-32021`, `error.data` `{"requiredCapabilities": {"extensions": {"io.modelcontextprotocol/tasks": {}}}}` |
| `tasks/get`, `tasks/update` or `tasks/cancel` with an unknown, expired or foreign `taskId`; `skills/get` or `resources/read` with an unknown URI | JSON-RPC `error` `-32602` (`Invalid params`) |

## 5. Discovery, `tools/list`, annotations and the Skills extension

### 5.1. Authoritative discovery (`read` with `schema`, `skills.list` and `skills.get`, Table T11)

5.1.1. Moved to `ATIP-0025` 3.2.

5.1.2. At L2, the guide operations `skills.list` and `skills.get` (`spec/core.md` 12.8) are served through `read` as
`{"operation": "skills.list", "arguments": {…}}` and `{"operation": "skills.get", "arguments": {"id": "<name>", …}}`.

5.1.3. Moved to `ATIP-0040` 3.1.

5.1.4. **`server/discover`.** Moved to `ATIP-0012` 3.1, but for the capabilities at L2:

- At L2, `capabilities` also declares `resources: {}` and `extensions: {"io.modelcontextprotocol/skills": {}}` (5.3),
  and, when the catalog contains at least one `async` operation,
  `"io.modelcontextprotocol/tasks": {}` in `capabilities.extensions` (7.2).

### 5.2. `tools/list` and tool annotations

5.2.1. Moved to `ATIP-0040` 4.1.

5.2.2. Moved to `ATIP-0040` 4.2.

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
(`spec/binding-mcp.md` 5.1.4), and MUST issue unguessable `meta.work.id` identifiers with high entropy. Because the Tasks extension forbids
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
| `taskId` | `meta.work.id` | `meta.work.id` (scoped to the authenticated caller, ATIP-0007 2.1). A `taskId` names no operation, so a tool whose catalog names more than one monitor MUST issue work ids that are unique across them; the server finds the work by its id among the monitors |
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

A task's `status` is never `"input_required"` (ATIP-0039 2.4). Progress notifications (`notifications/progress`) are not sent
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
  authenticated caller (ATIP-0007 2.1), the server MUST respond with the JSON-RPC error `-32602`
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

8.1. Moved to `ATIP-0009` 2.3.

8.2. **What the checker verifies on MCP** (informative; see `approaches/checker.md`). When invoked with
`atip check --bin <BINARY> --binding mcp`, the checker starts the MCP server using the fixture's `serve` entry, runs the
core checks (`spec/core.md` 3.6) through the MCP driver (rendering steps by ATIP-0040 2), and additionally verifies:

- equality of `tools/list` with the list of ATIP-0040 4: the entries of the effects that have an operation, in the order `read`,
  `write`, `destructive`, with their `description`, `inputSchema` (including `"x-mcp-header": "Operation"`), the minimal
  `outputSchema`, and ATIP-0040 Table T3b `annotations`, with no `openWorldHint`, `title` or `execution`, and each `operation`
  an `enum` of exactly the operation ids of that effect in the order of the catalog's `tree.operations`;
- the `server/discover` result of ATIP-0012 3.1 and `spec/binding-mcp.md` 5.1.4 (including `resources` and `io.modelcontextprotocol/skills` at L2, and
  `io.modelcontextprotocol/tasks` when an `async` operation exists), and the first-line pointer to `read` with
  `{"operation":"schema"}` (and `skills.list` / `skills.get` at L2) in its `instructions` (ATIP-0040 3.1);
- `-32022` with `{supported, requested}` for a request of another revision, and `-32602` (never a result) for an
  `initialize` request or a request missing required `_meta` fields (ATIP-0012 2);
- `resultType: "complete"` on every non-task result, and the caching hints of `tools/list`, `server/discover`,
  `skills/list` and `resources/list` (ATIP-0013 1, ATIP-0040 4.1, `spec/binding-mcp.md` 5.3);
- that each operation of the catalog runs through the tool of its effect and is refused with `WRONG_TOOL` through the
  other two (ATIP-0040 1.4);
- `structuredContent` equal to the ATIP envelope and `content` holding a single text block with the exact same JSON on
  every `tools/call` `CallToolResult` (ATIP-0013 1);
- `isError` false (or omitted) when `ok` is `true`, and `isError: true` when `ok` is `false` (ATIP-0013 3);
- JSON-RPC error `-32602` with the ATIP failure envelope (`OPERATION_NOT_FOUND`) in `error.data` when `tools/call`
  names an unknown MCP tool, and an ordinary failure result for an unknown operation or a collection without a verb
  (ATIP-0039 1.1, 3);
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
- absence of `resultType: "input_required"` and server-initiated requests during any call (ATIP-0039 2.4);
- when checked together with the CLI or HTTP binding of the same tool (`--binding cli,mcp`), the parity of
  ATIP-0025 1.1: equal operation documents for every operation reachable on both once the removals of
  ATIP-0025 2.1 are made, and the same envelope to the same request apart from the values that differ between
  two runs.
