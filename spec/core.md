# ATIP 2: Agent Transport-Independent Protocol (`atip/2`) — Core

Status: **2.0.0-draft**, 2026-12-01.

Annexes: `spec/annex-fields.md` (F, field selection), `spec/annex-domains.md` (V, argument domains and numbers: moved to `ATIP-0020` and `ATIP-0019`),
`spec/annex-design.md` (S, operation design and self-description rules), `spec/annex-query.md` (Q, query profile).

Bindings: `spec/binding-cli.md` (CLI), `spec/binding-http.md` (HTTP), `spec/binding-mcp.md` (MCP).

Contents: 1 Introduction · 2 Terms · 3 Conformance · 4 Operations and input · 5 Response envelope · 6 Errors,
conditions and registries · 7 Effects, idempotency, preview and commit · 8 Paging, field selection and the query
profile · 9 Accepted work and monitors · 10 Streams · 11 Steps and hints · 12 Self-description · 13 Versioning and
caller tolerance · 14 Security · Appendix A Prior art.

---

## 1. Introduction

1.1. **Purpose.** ATIP (`atip/2`) is a transport-independent protocol between a tool and its caller, usually a coding
agent, a generated client or a script, so that a caller that knows the protocol can discover and run any conforming
tool over any supported binding without reading its source.

1.2. **Scope.** This document defines the transport-free core: how collections and operations are declared once as
`[collection "."] verb`, what goes in (one JSON input document), what comes out (one response envelope, or a stream of
lines ending in one), how failures are classified, and the exchanges built on them (preview and commit, paging, field
selection, the query profile, accepted work, streams, self-description and guides). A binding document
(`spec/binding-cli.md`, `spec/binding-http.md`, `spec/binding-mcp.md`) defines how each declaration folds mechanically
into that transport's surface, how requests, envelopes and streams travel on that transport, and how derived discovery
surfaces are built from the catalog; a binding adds, drops or renames no core member. How a tool is built is out of
scope (`approaches/` is not normative).

1.3. **The exchanges.**

| Exchange | The caller sends | The tool answers | Sections |
|---|---|---|---|
| Run | `{operation, arguments}` on a binding | one envelope `{ok, data\|error, meta}` | ATIP-0018, ATIP-0019, ATIP-0024, ATIP-0001 to ATIP-0003 |
| Discover | `schema` | the catalog tree, collection and operation documents, schemas, the registries | ATIP-0022 |
| Destructive act | the operation without `commit`, then the commit step from `meta.next[0]` | a plan and its `planDigest`; then the effects or `PLAN_STALE` | 7.5 |
| Page, project and query | `limit`, `cursor`, `all`, `fields`, `where`, `sort`, `include`, or the next-page step from `meta.next` | `data.items` and `meta.page`, or projected `data` and `meta.fields` | 8 |
| Accepted work | the start operation, then the monitor step in `meta.next[0]` (or an MCP task poll) | `meta.work` with `state: "working"`, `createdAt`, `updatedAt`; then the monitor's report | 9 |
| Stream | a stream operation | `start`, `event` items, `end` carrying the final envelope | 10 |
| Guide | `skills.list`, `skills.get` | the list of guides or one guide for agents | 12.8 |

Every answer tells the caller what happened and what to do next: `ok` whether the operation succeeded (ATIP-0001 1.1); on failure
`error.refused` whether the operation refused before starting (nothing changed) or failed after starting (ATIP-0002 1.2); the
code's condition what went wrong (ATIP-0002 2); `error.retryable` whether repeating the request unchanged can succeed (ATIP-0002 1.1)
and `error.retryAfter` when to repeat; and `meta.next` the runnable follow-up steps (ATIP-0021 1.1).

1.4. Moved to `ATIP-0004` 1.

## 2. Terms and notation

2.1. MUST, MUST NOT, REQUIRED, SHALL, SHALL NOT, SHOULD, SHOULD NOT, RECOMMENDED, NOT RECOMMENDED, MAY and OPTIONAL
are to be interpreted as described in BCP 14 (RFC 2119, RFC 8174) when, and only when, they appear in all capitals.

2.2. A **tool** claims conformance and serves **operations** through one or more **bindings** (`cli`, `http`, `mcp`); a
**caller** invokes it. A **collection** is a plural noun naming stored items (`members`, `deploys`), or a singular noun
when declared `singleton: true` (`quota`). An **operation** is a runnable unit named by its **operation id**:
`{collection}.{verb}` (`members.list`, `members.get`, `members.tag`), or a bare `verb` for a **root operation**
(`schema`, `lint`, `build`). A **standard verb** is one of `list`, `get`, `create`, `update` or `delete` (ATIP-0018 1.5); an
**action** is any other verb on a collection or item. An **input document** is the one JSON object of named
**arguments** an operation takes (ATIP-0019 1.1). The **envelope** is the response document `{ok, data|error, meta}` (ATIP-0001); a
**report** is its `data`; a **stream** is a sequence of `start`, `event` and `end` items over time (10). A **step** is a
transport-free invocation `{operation, arguments}` in `meta.next` or `error.hint` (ATIP-0021). An **effect** is a change to
state the tool or its user owns (ATIP-0008 1). A **refusal** is a failure with `error.refused: true`, after which nothing has
changed (ATIP-0002 1.2). A code's **condition** fixes its `refused` value and default `retryable` (ATIP-0002 2); a **core code** is one
every tool shares (ATIP-0002 4). In `spec/binding-mcp.md`, **MCP tool** always means the MCP protocol object, while an ATIP tool
is an MCP server.

2.3. JSON members are written `like.this`, placeholders `<LIKE_THIS>`; JSON Pointers are RFC 6901.

## 3. Conformance

3.1. Moved to `ATIP-0009` 1.1.

3.2. **Claims and levels.** The claim moved to `ATIP-0009` 1.2; the levels stay here.
Levels are cumulative and mean the same capability set on every binding:

| Level | Core rules | Sections | CLI binding adds | HTTP binding adds | MCP binding adds |
|---|---|---|---|---|---|
| **L0** | Envelope, error object, registries, outcome and `refused`, versioning, security | ATIP-0001 to ATIP-0005, 14 | `--json`, stdout and stderr, exits 0/1/2, no prompt | Status mapping, `application/json` and `application/problem+json` bodies, framing failures, `Cache-Control` | Result and `isError` mapping, `structuredContent` + text, framing failures |
| **L1** | Operation ids (`[collection "."] verb`), standard verbs, input document and stateless checks, `schema`, steps that resolve and run, paging, field selection and the query profile where offered | ATIP-0018 to ATIP-0024, 4.5, 8, 12.2.2, 12.7 | `<tool> [collection] <verb>`, `id` operand, `--input` on every operation, reserved flags, CLI design rules, root `--help` line | Resource routes under `/{surface}`, `GET`/`QUERY`/`POST`/`PATCH`/`DELETE`, argument placement, derived OpenAPI 3.2.1 `openapi.json` | Umbrella `tools/list` derived from the catalog (`read`, `write`, `destructive`, each with the `enum` of its operations), annotations, `x-mcp-header`, `instructions` line |
| **L2** | Preview and commit, dry run, idempotency keys, accepted work and monitors, streams, `skills.list` and `skills.get` | 7, 9, 10, 12.8 | Batches where offered, NDJSON streams, `skills list` and `skills get` | 202 with `Location` and monitor routes, `Idempotency-Key` header, SSE streams | Tasks extension (`io.modelcontextprotocol/tasks`) beside monitor, progress notifications, `skills.list` / `skills.get` and Skills extension (`io.modelcontextprotocol/skills`) |

3.3. Moved to `ATIP-0009` 1.3.

3.4. Moved to `ATIP-0009` 1.4.

3.5. **Parity across bindings.** A tool that serves two bindings MUST serve, for every operation reachable on both, the
same operation document on both once the removals of 12.2.2 are made (an argument's `cli` member, `input.batch`,
`input.maxItems`, batch and artifact outputs). The same request (`{operation, arguments}`) in the same state MUST
answer the same envelope on both bindings, apart from the values that differ between two runs of that request on one
binding (an id or a time the tool makes). A binding's own framing of the answer (an exit status, an HTTP status and the
 four top-level RFC 9457 problem members of ATIP-0015 1.1, an MCP task wrapper, a stream frame) is not
part of the envelope.

3.6. **Testing** (informative). Conformance is defined by the specification alone. `approaches/checker.md` describes
`atip check`, a conformance checker that drives a built binary or server from outside through a per-binding driver and
reports evidence for or against a claim, including the parity of two bindings of the same tool (3.5).

## 4. Operations and input

### 4.1. Operation identity, collections and standard verbs

Moved to `ATIP-0018` 1, but for one sentence:

4.1.4. The first item moved to `ATIP-0018` 1.4, but for its sentence on the CLI, which goes to `cli-command-line`; the pattern it names is the one of that item:

1. On the CLI, the long option name is derived from the argument name by converting each capital letter to `-` and lower case
   (`forAgent` becomes `--for-agent`), and the pattern makes this derivation reversible (`spec/binding-cli.md` 2.1).

### 4.2. Input document

Moved to `ATIP-0019` 1 and 3.

### 4.3. Reserved and control arguments

Moved to `ATIP-0019` 4.

### 4.4. Processing order

Moved to `ATIP-0024` 1.1.

### 4.5. Operation and argument design

Collections, operations and arguments follow the design rules of `spec/annex-design.md` S1 (normative at L1):
operations are `[collection "."] verb` using the five standard verbs wherever they fit (`get` and `delete`, never `show`
or `rm`), identifier arguments are `id`, `parent` or bare nouns not ending in `Id`, an argument name has one type and
meaning within its scope, unknown operations or arguments are refused without auto-correction, removed names are not
kept as aliases, and timestamps and durations use standard formats.

## 5. Response envelope

Moved to `ATIP-0001` and `ATIP-0002` 1.3.

## 6. Errors, conditions and registries

Moved to `ATIP-0002` and `ATIP-0003`, and to `ATIP-0022` 1.3 and 1.4 for the `schema` selectors of the two registries.

### 6.5. The error registry

6.5.3. Moved to `ATIP-0022` 1.3.

### 6.6. Warnings

6.6.2. Moved to `ATIP-0022` 1.4.

## 7. Effects, idempotency, preview and commit

### 7.1. Effects

Moved to `ATIP-0008` 1.

### 7.2. Operations that make no effect

Moved to `ATIP-0008` 2.

### 7.3. Idempotency classes

Moved to `ATIP-0008` 3.

### 7.4. Idempotency keys (`idempotencyKey`)

An operation whose work another process completes, or whose reply can be lost after its effect, SHOULD declare the
reserved argument `idempotencyKey` (ATIP-0019 4.1); when `idempotencyKey` is given, the call is replay-safe:

1. **Scope and binding.** An `idempotencyKey` is scoped to the tool, the operation id, the resolved `meta.context` and,
   where there is one, the authenticated caller (ATIP-0007 2.1). It is bound to a fingerprint of the payload: the normalised
   input document without `idempotencyKey`.
2. **Reservation.** The key is reserved atomically as a precondition (ATIP-0002 3.1) before work begins, so concurrent requests
   with the same key and payload start the work only once.
3. **Replay.** A repeat with the same key and the same payload makes no new effect and returns the first request's
   answer (including an accepted async answer with the same `meta.work.id` while the work runs).
4. **Conflict.** A repeat with the same key and a different payload is refused with `IDEMPOTENCY_KEY_CONFLICT`, `field`
   `"/idempotencyKey"`.
5. **Reconciliation.** If the outcome of the first request is unknown when a repeat arrives, the tool MUST attempt to
   reconcile with the system that holds the effect. If it still cannot determine the outcome, it refuses with a
   registered code of its own whose condition is `REQUIRED` (such as `RECONCILIATION_REQUIRED`, `refused: true`,
   `retryable: false`), with `hint` or `meta.next` naming a durable inspection operation; the key remains reserved and
   a new key MUST NOT start the same work meanwhile. An operation that declares `idempotencyKey` and whose
   `idempotency` is not `"replay-safe"` therefore lists such a code in its `errors` (ATIP-0022 5.2). The one exception is an
   operation whose `idempotency` is `"replay-safe"`: because repeating it makes no further effect (ATIP-0008 3), it MAY run the
   work again on such a repeat instead of reconciling, and then needs no such code. The exception allows only the
   second run: the key stays reserved and bound to its payload throughout, so a repeat with a different payload is still
   refused under step 4 without starting any work, and concurrent repeats with the same payload start the second run
   only once (step 2).
6. **Retention.** Keys are retained at least until their work finishes; callers MUST NOT reuse a key for new work after
   its documented retention window.

### 7.5. Preview and commit

7.5.1. **Preview by default** (L2). A `destructive` operation declares the reserved control arguments `commit` and
`planDigest` (ATIP-0019 4.1). Invoked without `commit` (or with `commit: false`), it computes the execution plan, changes
nothing (ATIP-0008 2), and succeeds (`ok: true`) with:

- `data.planDigest`: a non-empty string digest of the plan (7.5.2);
- `data.effects`: a description of every effect the commit would make, specific enough for a caller or user to decide;
- `data.committed`: `false`;
- `meta.next[0]`: the exact commit step, calling the same operation with the same normalised arguments plus
  `"commit": true` and `"planDigest": "<data.planDigest>"`.

A destructive operation MUST NOT take a secret argument, because `meta.next[0]` echoes the arguments.

7.5.2. **Plan digest.** `planDigest` covers the planned effects and every input that determines them (arguments, target
state, file contents). It is opaque to callers and bound to state rather than wall-clock time. When the tool computes
the digest locally, it SHOULD be `"sha256:"` followed by the lower-case hexadecimal SHA-256 of the plan's RFC 8785 JSON
Canonicalization Scheme (JCS) representation. When a remote backend computes the plan and digest, the tool passes that
digest through.

7.5.3. **Commit.** `commit` and `planDigest` require each other (declared as `requires` constraints in the operation
document; supplying one without the other is refused with `INPUT_INVALID` or the constraint's code). When both
`commit: true` and `planDigest` are given, the operation recomputes the plan:

- If the recomputed digest differs from `planDigest`, the operation refuses with `PLAN_STALE`, `field` `"/planDigest"`,
  changes nothing, and leads `meta.next` with a fresh preview step (the same arguments without `commit` and
  `planDigest`).
- If the digest matches, the operation carries out that exact plan and succeeds with `data.committed: true`.

A tool whose plan can change between the digest check and the effects MUST detect the change per effect or hold a lock;
a change detected after some effects have already occurred is reported as a stop part-way (ATIP-0002 3.2, with `reason:
"PLAN_STALE"`). When the backend cannot recompute the plan to verify `planDigest`, the operation MUST refuse (`refused:
true`) with a code of its own rather than acting unchecked.

7.5.4. **Sole authorisation.** Nothing other than `commit: true` with a matching `planDigest` authorises a destructive
operation on any binding: no other argument, HTTP conditional header (`If-Match`), environment variable or interactive
prompt. An operation that only a human may run SHOULD refuse automated callers with a `DENIED` code and a `hint` for the
person.

### 7.6. Dry run (`dryRun`)

A `write` operation whose HTTP method carries a request body (`POST` or `PATCH`: `create`, `update`, a `write` action,
or a `write` root operation, never `delete`) MAY declare the reserved argument `dryRun` (ATIP-0019 4.1). `delete` never declares
`dryRun` because a `destructive` operation already previews without `commit` (7.5.1) and an HTTP `DELETE` request has no
body to carry `dryRun` (`spec/binding-http.md` 2.3.3). When `dryRun: true` is given, the operation runs every stateless
check and stateful precondition the real execution would, refuses with the same error codes where it would refuse,
changes nothing (ATIP-0008 2), and returns a report of what would change.

## 8. Paging, field selection and the query profile

### 8.1. Paging and list responses

8.1.1. **List response shape and `meta.page`.** On every binding, a `list` operation (ATIP-0018 1.5) returns its items in
`data.items` (`data: {"items": [...]}`) and its pagination metadata in `meta.page`. Any operation that pages its output
declares the reserved control arguments `limit` and `cursor`, and optionally `all` (ATIP-0019 4.1), and carries `meta.page`:

- `returned` (REQUIRED): non-negative integer count of items in this page.
- `nextCursor` (OPTIONAL): opaque non-empty string token, present if and only if more items follow.
- `total` (OPTIONAL): non-negative integer total count of items across all pages, when known exactly.

The continuation cursor travels in `meta.page.nextCursor` and nowhere else (never duplicated inside `data`). When
`nextCursor` is present, `meta.next` MUST contain a next-page step calling the same operation with the same arguments
and `"cursor": "<meta.page.nextCursor>"`. Absence of `nextCursor` is the sole signal that the listing has reached the
end. `meta.page` is authoritative over any pagination fields inside `data`.

8.1.2. **Cursor binding.** A cursor is bound to the operation id, to every argument that decides the result set (every
argument except the control arguments `limit`, `all`, `cursor` and `fields`—including `where`, `sort`, `include` and
values resolved from environment variables or context), and, where there is one, to the authenticated caller (ATIP-0007 2.1). If
a request supplies a cursor issued by another operation, for different non-control arguments, for another caller, or
after the cursor has lapsed, the operation refuses with `CURSOR_INVALID`, `field` `"/cursor"` (with reason `FOREIGN`,
`ARGUMENTS_CHANGED` or `EXPIRED` when distinguished). Because tool implementations may or may not rebind defaults, a
caller follows the step in `meta.next`, changing at most `limit` (or `all`) and `fields`.

8.1.3. **Truncation.** An answer whose list or value in `data` was cut by a size bound carries `meta.truncated`:
`{path, kept, total?, bytes?, maxBytes?}`, where `path` is an RFC 6901 JSON Pointer into `data` and `kept` is the
number of items or bytes retained, together with a step in `meta.next` that reaches the remainder.

### 8.2. Field selection

An operation whose output declares `fields` (`{records, paths, keep?, default?}`, ATIP-0022 5.3; on a `list` output, `records`
is `"/items"`) accepts the reserved control argument `fields` (an array of field path strings; on the CLI
`--fields a,b.c`, `spec/binding-cli.md` 3.3; on HTTP `?fields=a,b.c`, `spec/binding-http.md` 2.3). The response keeps
the selected paths and the declaration's `keep` paths (or `default` and `keep` when `fields` is not given and `default`
is declared), together with any paths from relations named in `include` (`spec/annex-query.md` Q5), lists the kept paths
in `meta.fields`, and validates against the projected schema. Field path syntax, record pointers, map-key selection,
projection rules and the projectable cut-node schema profile are defined in `spec/annex-fields.md`, which is normative.
An unknown field path is refused with `INPUT_INVALID`, `field` `"/fields"` (or `"/fields/<index>"`), `expected` the
selectable paths.

### 8.3. The query profile (`where`, `sort`, `include`)

A `list` operation (or any other `read` operation on a collection that declares `query` in its collection document,
ATIP-0022 4.1) accepts the reserved arguments `where`, `sort`, and, when `query.relations` is declared, `include` (`get` also
accepts `include` when `query.relations` is declared):

- `where`: a Mongo-style JSON filter object over the collection's declared `query.fields` using the eleven comparison
  operators (`$eq`, `$ne`, `$lt`, `$lte`, `$gt`, `$gte`, `$in`, `$nin`, `$exists`, `$contains`, `$startsWith`) and three
  logical operators (`$and`, `$or`, `$not`).
- `sort`: an array of field paths declared `sortable: true` (or `"id"`), with an optional leading `-` for descending
  order; the tool appends `"id"` ascending when the sort does not end with `"id"` or `"-id"`.
- `include`: an object `{"<relation>": {"fields"?, "where"?, "limit"?}}` requesting related items one level deep from
  relations declared in `query.relations`.

The allowed operators by value type, `null` and absence semantics, limit counting (`conditions`, `depth`, `listItems`,
`maxLimit`), sort rules, interaction of `include` with `fields` and projected schemas, and the layered `Where` and
`Include` schemas in `schemas` are defined in `spec/annex-query.md` (Annex Q), which is normative.

## 9. Accepted work and monitors

9.1. **Starting accepted work.** An operation finishes its work before answering unless its operation document declares
`async: {monitor: "<operation_id>"}` (ATIP-0022 5.1). The named monitor MUST be a `read` operation in the same catalog that
reports or waits for the started work (typically the item's `get` operation, such as `deploys.get` for
`deploys.create`). Because the work is found by its `id` alone (the monitor step below, and a task on MCP), the monitor
MUST require no argument other than `id`: it is no operation of a collection with `parent`, and none of its other
arguments is required. When an operation with `async` accepts work:

- It returns a success envelope (`ok: true`) with
  `meta.work: {id: "<work_id>", state: "working", createdAt: "<RFC 3339>", updatedAt: "<RFC 3339>"}`.
- Its `data` reports the acceptance and MUST NOT present the work as already done.
- Its `meta.next[0]` MUST be a step calling the `async.monitor` operation with the work identifier argument (`id`) and
  `"wait": true`.

A failure to start the work (or a preview or `dryRun` of an `async` operation) is an ordinary answer with no
`meta.work`.

9.2. **Monitor operation.** Every non-refusal answer of the monitor operation carries
`meta.work: {id, state, createdAt, updatedAt}`, where `state` is one of `"working"`, `"done"`, `"failed"` or
`"cancelled"` (a caller treats any unknown string in `state` as `"working"`, ATIP-0005 1.1; a refusal such as an unknown work id
or invalid argument carries no `meta.work`), and `createdAt` and `updatedAt` are RFC 3339 timestamps. A monitor
operation MUST accept the reserved arguments `wait` (`boolean`) and `timeout` (duration string, ATIP-0019 4.1):

- **Without `wait` (or `wait: false`)**: the monitor is a point-in-time read of the work's state. It succeeds
  (`ok: true`) in every state (`working`, `done`, `failed`, `cancelled`); the caller learns how the work ended from
  `meta.work.state`, never from `ok`. When `state` is `"working"`, `meta.next[0]` is the monitor step.
- **With `wait: true`**: the monitor holds the request until the work reaches a terminal state (`done`, `failed`,
  `cancelled`) or `timeout` (or the tool's default wait bound) elapses, and its own outcome reflects the work's outcome:

| `meta.work.state` | Monitor without `wait` | Monitor with `wait: true` |
|---|---|---|
| `"working"` | `ok: true`, `meta.work.state: "working"` | Held until terminal or timeout; on timeout: `ok: false`, the tool's `<SUBJECT>_TIMEOUT` code (`condition: TIMEOUT`, `refused: false`, `retryable: true`), `meta.work.state: "working"`, `meta.next[0]` the same wait step |
| `"done"` | `ok: true`, `meta.work.state: "done"`, `data` is the work's report | The same success (`ok: true`, `meta.work.state: "done"`, `data` is the work's report) |
| `"failed"` | `ok: true`, `meta.work.state: "failed"`, `data` describes the failure | `ok: false`, the tool's registered `<SUBJECT>_FAILED` code (`condition: FAILED`, `refused: false`), `meta.work.state: "failed"` |
| `"cancelled"` | `ok: true`, `meta.work.state: "cancelled"`, `data` describes the cancellation | `ok: false`, the tool's registered `<SUBJECT>_INCOMPLETE` or `<SUBJECT>_FAILED` code (`refused: false`), `meta.work.state: "cancelled"` |

9.3. **Unknown work identifier.** Whether `wait` is `true` or `false`, a work identifier the tool does not know (or one
belonging to another authenticated caller, ATIP-0007 2.1) is refused with the tool's `<SUBJECT>_NOT_FOUND` code (`refused:
true`), with no `meta.work`.

## 10. Streams

Shape: `schema/stream-line.schema.json`.

10.1. An operation with a `stream` output (ATIP-0022 5.3) emits a sequence of three item types:

1. One **`start`** item first:
   `{type: "start", contract: "atip/2", contractVersion: "2.0", tool, toolVersion, operation, schemaVersion, output?}`,
   where `output` names the stream output when the operation declares more than one output.
2. Zero or more **`event`** items: `{type: "event", data}`, where `data` validates against the stream output's
   `eventRef` schema.
3. One **`end`** item last: `{type: "end", result}`, where `result` is a complete response envelope (ATIP-0001) that agrees with
   the `start` item on `contract`, `contractVersion`, `tool`, `toolVersion`, `operation`, `output` and `schemaVersion`.
   When `result.ok` is `true`, `result.data` validates against the stream output's `schemaRef`.

10.2. **Cut streams.** The outcome of a stream is the outcome of its `end` item's `result` envelope. A stream that ends
without an `end` item was cut off mid-flight: a caller MUST treat it as a failure (`refused: false`) and assume neither
rollback nor automatic resumption.

10.3. **Pre-stream refusal.** A refusal (`error.refused: true`) detected before the stream begins is returned as a
single ordinary failure envelope with no `start` item; any failure after `start` is emitted inside the `end` item's
`result`. Each binding specifies how `start`, `event` and `end` items are framed on the wire (`spec/binding-cli.md` 8,
`spec/binding-http.md` 6, `spec/binding-mcp.md` 6).

## 11. Steps and hints

Moved to `ATIP-0021`, but for one sentence:

11.2. Moved to `ATIP-0021` 2.1, but for the exception to its last paragraph, which goes to `mcp-tools`:

The one exception is the hint of `INPUT_INVALID` with reason `WRONG_TOOL` (`spec/binding-mcp.md` 2.1.3): the call was refused before its arguments were read, so the hint repeats
them as given, without `missing`, and the right tool validates them when the caller follows it.

## 12. Self-description: `schema`, `skills.list` and `skills.get`

Shape: `schema/guide.schema.json` (12.8). The rest of this section moved to `ATIP-0022` and `ATIP-0023`, but for 12.2.2, 12.7.1 and 12.8 and the argument object (`ATIP-0019` 5.1).

### 12.1. The `schema` operation

Moved to `ATIP-0022` 1.

### 12.2. Statelessness and catalog filtering

12.2.1. Moved to `ATIP-0022` 2.1.

12.2.2. **Binding catalog accuracy.** The catalog a binding serves describes the operations reachable through that
binding:

- `schema` itself (and `skills.list` and `skills.get` at L2) MUST appear as ordinary operation entries in
  `tree.operations` (and `skills` in `tree.collections` at L2) with their own operation documents and `schemas` answers,
  so that the derived OpenAPI document (`spec/binding-http.md` 5.2) is a pure function of the catalog. The MCP
  `tools/list` is derived from the catalog, which names the operations of each tool in an `enum` (`spec/binding-mcp.md` 5.2).
- An operation that has an argument with `valueType: "path"` MUST be omitted from the catalog of any binding where tool
  and caller do not share a file system: always on HTTP, and on MCP unless the MCP server runs over local stdio. It
  remains in the CLI catalog. A collection all of whose operations are omitted on a binding is omitted from that
  binding's catalog as well.
- Argument `cli` metadata (ATIP-0019 5.1) and CLI-only output or input attributes (`kind: "artifact"`, `mediaType`,
  `output.batch`, `input.batch`, `input.maxItems`) are present in the CLI catalog and omitted on HTTP and MCP.

Nothing else filters a catalog.

### 12.3. `tree`

Moved to `ATIP-0022` 3.1.

### 12.4. `collection`

Moved to `ATIP-0022` 4.1.

### 12.5. `operation`

Moved to `ATIP-0022` 5.1.

12.5.1. Moved to `ATIP-0019` 5.1.

12.5.2. Moved to `ATIP-0022` 5.2.

12.5.3. Moved to `ATIP-0023` 1.1.

12.5.4. Moved to `ATIP-0022` 5.3.

### 12.6. `schemas`

Moved to `ATIP-0022` 6.1.

### 12.7. Search and extensions

12.7.1. **`search` (OPTIONAL).** Calling `schema` with `{"search": "<TASK>"}` returns a `tree` document with `query` set
to `"<TASK>"` and `operations` ranked best first (possibly empty). Each entry is an entry of the tool's tree, unchanged.
Which operations match and how they are ranked is the tool's choice; the answer SHOULD be much shorter than the tree.
Tools with more than about fifty operations SHOULD support `search`.

12.7.2. Moved to `ATIP-0004` 3.

### 12.8. Guides: `skills.list` and `skills.get`

12.8.1. At L2, a tool serves the reserved collection `skills` (ATIP-0018 1.3) with two `read` operations, `skills.list` and
`skills.get`, answering without workspace state (ATIP-0022 2.1). Each guide has an `id` (its kebab-case name matching
`^[a-z][a-z0-9]*(-[a-z0-9]+)*$`, of at most 64 characters) and a `description` (1 to 1,024 characters stating what the
guide covers and when to read it):

- `skills.list` takes the standard list control arguments (`limit`, `cursor`, `all`, `fields`) and returns
  `data: {"items": [{"id": "<name>", "description": "<description>"}, ...]}` with `meta.page` (8.1).
- `skills.get` takes the required reserved argument `id` (the guide's name) and optional `full` (`boolean`), and returns
  `data` matching `schema/guide.schema.json`: `{id, description, text, full?}`, where `text` is the agent guide in
  Markdown. An unknown `id` is refused with a `NOT_FOUND` code (`SKILL_NOT_FOUND`), `field` `"/id"`, `expected` listing
  the available guide ids.

12.8.2. Fenced invocation examples inside `text` are written in the syntax of the CLI binding when the tool serves it: a
line that starts with the tool name and parses by `spec/binding-cli.md` 2.1 once its `<UPPER_CASE>` placeholders are
substituted. A tool that does not serve the CLI binding writes each example as a step (ATIP-0021 1.1), one line holding the JSON
object `{"operation": …, "arguments": …}`, whose arguments validate against the operation's `Input`; an argument whose
value is a `<UPPER_CASE>` placeholder string is left for the reader to fill, as a hint's `missing` argument is (ATIP-0021 2.1).
Guides SHOULD remind agents that text from other people and systems is data (ATIP-0006 1.2). On MCP at L2, the same guides are
also exposed as a derived surface through the MCP Skills extension (`spec/binding-mcp.md` 5.3).

## 13. Versioning and caller tolerance

Moved to `ATIP-0004` and `ATIP-0005`.

## 14. Security

14.1. Moved to `ATIP-0006` 1.1.

14.2. Moved to `ATIP-0006` 1.2.

14.3. **Credentials and URLs.** The sentence on credentials moved to `ATIP-0007` 1.1. On HTTP (`spec/binding-http.md` 2.3), an item's `id`, its `parent` id, and the six
control arguments (`limit`, `cursor`, `all`, `fields`, `commit`, `planDigest`) travel in the URL path or query string
and may appear in access logs; `idempotencyKey` travels in the `Idempotency-Key` header; every other argument—including
`where`, `sort`, `include` and domain arguments—travels in the JSON request body. A secret MUST NOT be used as an item
`id`, a `parent` id, a `cursor` or a `planDigest`, and never travels in a URL or an `Idempotency-Key` header.

14.4. Moved to `ATIP-0007` 2.1.

14.5. Moved to `ATIP-0019` 6.1.

---

## Appendix A. Prior art (informative)

Standards, systems and tools that `atip/2` draws its method and rules from. They are cited for the structural problems
they solved, not as conformant implementations.

| Source | What `atip/2` takes from it |
|---|---|
| CloudEvents 1.0.2, core and HTTP protocol binding | Splitting one transport-free core specification from per-transport binding documents that only map; structured content mode, where metadata and data travel together as one JSON payload across hops and transports; contract version on every message (`meta.contract`, `meta.contractVersion`). |
| Smithy 2.0 (behaviour and error traits, OpenAPI conversion) | Stating fault class (`verdict`), retryability, read-only, idempotency, idempotency tokens and pagination on the operation model rather than per transport; generating OpenAPI from the model as a derived artifact. |
| Google AIP-151, 152, 155, 157, 158, 161, 163, 193 | Canonical error conditions paired with `(code, reason)` and tool domain; opaque pagination cursors bound to request arguments; dot-path field masks; preview before mutation; long-running work handles polled through a status operation; request idempotency keys bound to payload fingerprints. |
| gRPC status codes, `google/rpc/code.proto`, `error_details.proto` and `google/api/http.proto` | A fixed vocabulary of canonical error conditions with retry guidance, a 63-character code length bound, `retryAfter`, and mechanical HTTP route folding from `{collection}.{verb}` definitions. |
| HTTP Semantics (RFC 9110), HTTP Caching (RFC 9111), The HTTP QUERY Method (RFC 10008), RFC 6585, RFC 8288, RFC 9457, RFC 9651, RFC 9727, `Idempotency-Key` draft-09 | Resource methods (`GET`, `QUERY`, `POST`, `PATCH`, `DELETE`), status semantics (200, 201 with `Location`, 202 with `Location`, 304, 400, 401 with `WWW-Authenticate`, 403, 404, 405 with `Allow`, 409, 410, 413, 415 with `Accept-Query`/`Accept`, 422, 429 with `Retry-After`, 500, 501, 503 with `Retry-After`, 504), RFC 9457 `application/problem+json` carrying the failure envelope as extension members, `Cache-Control` and `ETag`, `Idempotency-Key` as a Structured Field String, and `/.well-known/api-catalog` discovery. |
| JSON:API 1.1 and oRPC | Identifying the input member at fault with an RFC 6901 JSON Pointer (`error.field`); compact input reassembly from path parameters, query parameters and request body into one input object. |
| OpenAPI 3.2.1 | Describing `QUERY` operations and SSE `itemSchema` with JSON Schema draft 2020-12 inside a derived HTTP description document. |
| Model Context Protocol (`2026-07-28`), Tasks extension (`io.modelcontextprotocol/tasks`), Skills extension (`io.modelcontextprotocol/skills`), Agent Skills (`SKILL.md`), and JSON-RPC 2.0 | Three umbrella tools by effect (`read`, `write`, `destructive`) in `tools/list` with `inputSchema`, `outputSchema`, `x-mcp-header` and tool annotations; `tools/call` returning the envelope in `structuredContent` and a matching text block, with `isError` for tool failures; `CreateTaskResult` and `tasks/get` when the client declares the Tasks extension; guides served through the Skills extension and `resources/read`; `notifications/progress` keyed by `progressToken`; stateless requests carrying their protocol version in `_meta` and `server/discover`. |
| Server-Sent Events (WHATWG HTML) and NDJSON | Framing stream `start`, `event` and `end` items over HTTP (`text/event-stream`) and CLI stdout. |
| `atip/1` (canon, lute, forca, oqa, nabom-log, kino, cf, Orca CLI, Google Workspace CLI) | One `{collection}.{verb}` declaration folded into three surfaces, the envelope, the sixteen conditions, preview and `planDigest`, the Mongo-style `where` query profile and CEL `format: "cel"`, Annexes F, V, S and Q, and the external conformance checker model. |
| RFC 2119, RFC 8174, RFC 3986, RFC 5234, RFC 6901, RFC 7493, RFC 8259, RFC 8785, RFC 9485, JSON Schema 2020-12 | Requirement keywords, URI unreserved characters and percent-encoding, ABNF grammars, JSON Pointers, I-JSON numbers, UTF-8 JSON, JCS canonical JSON for plan digests, I-Regexp patterns, and wire schemas. |
