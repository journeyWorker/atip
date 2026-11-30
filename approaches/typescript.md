# TypeScript, Effect 4 and zod: one core across CLI, HTTP and MCP

Not normative. How `@journeykit/atip` 0.3.0 (`packages/atip`) implements `atip/2` (contract version `2.0`) for
TypeScript tools built on Effect 4 and zod 4. Normative rules live in `spec/2/core.md` (`core`),
`spec/2/binding-cli.md` (`binding-cli`), `spec/2/binding-http.md` (`binding-http`), `spec/2/binding-mcp.md`
(`binding-mcp`), and the annexes `spec/2/annex-fields.md` (Annex F), `spec/2/annex-domains.md` (Annex V) and
`spec/2/annex-design.md` (Annex S). Tools that implement `atip/1` stay on `@journeykit/atip` 0.2.

## 1. Why a zod object is the single source of an operation's input

A tool that writes its catalog by hand and parses inputs separately states every argument twice: once in the published
description (`valueType`, `required`, `default`, `domain`, CLI flags) and once in the decoder or handler. Whenever one
side drifts, callers that trust `schema` construct requests the handler refuses, or the handler accepts values the
published schema says are invalid.

In `@journeykit/atip` 0.3.0, each operation is declared once with `defineOperation(spec, handler)`. Its `input` is a
`z.ZodObject`, one property per named argument (`core 4.2`). Every schema on the TypeScript side uses zod 4
([D47](../decisions/D47-zod.md)). Effect 4 is used where execution needs typed error channels and effects: a handler
returns `Effect.Effect<D | Answer<D>, FailureOf<E> | CoreFailure>`, so failing with an error code absent from `errors`
(other than a core code in `CoreErrors`) is a compile-time type error (`test/define-types.test.ts`).

### 1.1 Deriving the catalog argument object from zod

`deriveArgument(name, schema)` (`src/operation.ts`) inspects each property of `spec.input.shape` without coupling to
zod's internal check AST:

1. **Unwrapping wrappers.** It walks outer wrappers (`.optional()`, `.default(value)`, `.readonly()`, `.nonoptional()`,
   and one `z.array(element)` wrapper for repeatable arguments), collecting metadata registered via `.meta()` or
   `.describe()` in `z.globalRegistry` at any layer.
2. **Reading value type and domain from JSON Schema.** For the inner element schema, it calls
   `z.toJSONSchema(current, { io: "input", unrepresentable: "any" })`.
   - `type: "string"` with `enum` becomes `valueType: "enum"` and `possibleValues: [...]`.
   - `type: "boolean" | "number" | "string"` becomes that `valueType` (with `"string"` omitted in the catalog document
     because it is the default, `core 12.5.1`).
   - `type: "integer"` (`z.int()`) becomes `valueType: "integer"`. Zod's own safe-integer bounds (`±9007199254740991`)
     are stripped from `domain` because `atip/2` implies the IEEE 754 safe-integer range for every integer (Annex V3).
   - Remaining JSON Schema keywords (`minimum`, `maximum`, `exclusiveMinimum`, `exclusiveMaximum`, `multipleOf`,
     `minLength`, `maxLength`, `pattern`, `format`, …) become the argument's `domain` when non-empty.
3. **Tags for value types and sharing outside zod's primitives.** A `WeakMap` keyed by `schema._zod.def` (so tags
   survive `.meta()` and `.describe()` clones) marks four special cases:
   - `pathArgument()` tags a `z.string()` as `valueType: "path"`.
   - `jsonArgument(domain)` tags a custom non-null JSON schema with `valueType: "json"` and its catalog `domain` object.
   - `sharedArgument(name, schema)` tags an argument shared across operations (`core 12.3`): the operation document
     lists `"name"` as a string reference, and `buildCatalog` lifts the derived `ArgumentDocument` into `tree.arguments`.
   - `reserved.<name>` tags one of the fixed-shape reserved arguments (`commit`, `planDigest`, `limit`, `cursor`, `all`,
     `dryRun`, `idempotencyKey`, `wait`, `timeout`, `core 4.3.1`), which the operation document also lists by string
     name. If an operation needs a custom default or help text on a reserved name (for example `limit` with
     `.default(50)` or `timeout` with `.default("10m")`), it declares a regular zod field under that name;
     `argumentEntries` verifies that its derived `valueType` still matches the reserved definition.
4. **CLI metadata in `.meta({ cli })`.** Command-line facts (`position`, `variadic`, `short`, `valueName`, `env`,
   `commaList`, `count`, `binding-cli 2.3`) live in `.meta({ cli: { ... } })`. `cliWithoutDefaults` strips default
   values (`variadic: false`, `commaList: false`, `count: false`, and `valueName` when equal to the argument's
   `UPPER_SNAKE` name) before emitting the CLI catalog (`binding-cli 9.2` rule 4).

### 1.2 Deriving `Input` and running step 2 validation

In `atip/2`, an operation's `Input` JSON Schema in `schema` (`schemas: true`) and in HTTP `openapi.json` is a
mechanical function of its full argument set (`core 4.2.2`). `deriveInput(args)` (`src/catalog.ts`)
builds that exact draft 2020-12 object schema (`type: "object"`, `additionalProperties: false`, `properties`,
`required`) from the catalog argument objects—including shared arguments, reserved arguments, and the `fields` argument
implied when an output declares field selection.

At request time, `validate` (`src/core.ts`) executes steps 2 and 3 of `core 4.4` in order:

1. **Step 2 (input document against `Input`).** It checks that the input is a JSON object, collects every missing
   required argument (`MISSING_ARGUMENT`), every unknown key (`UNKNOWN_ARGUMENT`, with `expected` and a `schema` hint),
   and every type or domain violation (`INVALID_VALUE`, checked by `checkValue` in `src/schema-check.ts` against the
   derived property schema). When an input has two or more step-2 problems, all of them are returned together in
   `error.details` (`core 6.1.1`).
2. **Step 3 (constraints, zod decode, validators, field paths).**
   - Stateless constraints (`atLeastOne`, `exactlyOne`, `atMostOne`, `requires`, `forbids`, plus the implied mutual
     `requires` between `commit` and `planDigest`) are checked against the explicitly given arguments (excluding arguments
     filled from `cli.env`).
   - `spec.input.safeParse(document)` runs to fill zod `.default(...)` values and produce the typed `values` object for
     the handler.
   - Each declared validator (`spec.validators`) runs against `values` and refuses with its declared error code and
     reason when `check(values)` returns a problem.
   - If the operation's report output declares `fields`, any requested `fields` paths are checked with `selectable`
     (`src/fields.ts`, Annex F3) before the handler runs.

## 2. One transport-free core with thin adapters

`atip/2` separates the protocol core from transport framing (`core 1.2`). In the package, `defineTool` builds the CLI
catalog once, projects the HTTP and MCP catalogs from it, and exposes one transport-free `handle(core, catalog, request,
context)` function (`src/core.ts`).

```
defineOperation(...) ──► buildCatalog(spec) ──► projectCatalog(cli, binding, stdio)
                                │                        │
                                ▼                        ├──► schema / skills_show
                           Core (handle)                 ├──► openApi(httpCatalog)
                                ▲                        └──► toolsList() (three effect tools)
          ┌─────────────────────┼─────────────────────┐
          │                     │                     │
       runCli             fetchHandler           mcpHandler
    (src/cli.ts)          (src/http.ts)         (src/mcp.ts)
```

### 2.1 Catalog projection across bindings

`buildCatalog` constructs the full CLI catalog (`binding: "cli"`). `projectCatalog(cli, binding, stdio)`
(`src/catalog.ts`) derives the HTTP and MCP catalogs by applying the projection rules of `core 12.2.2`:

- Every argument's `cli` member is stripped (both in `operation.arguments` and in `tree.arguments`).
- Batch outputs (`batch: true`), `input.batch`, `input.maxItems`, and `artifact` outputs are removed, and `schemas`
  retains only `Input` and the output schemas reachable from the remaining outputs.
- Any operation that takes an argument with `valueType: "path"` is omitted unless the caller shares the local file
  system (`binding === "cli"` or `binding === "mcp"` with `stdio: true`). Groups that lose all of their operations are
  removed from `tree.operations` and `groups`.

From the projected catalog, `openApi` (`src/catalog.ts`) derives the OpenAPI 3.1.1 document (`binding-http 5.2`),
where `surfaceSchemas` runs `relaxSchemas` (`src/fields.ts`) to drop `required` from object cut nodes at and below
`fields.records` so projected responses validate against the published output schema (Annex F5). MCP's `tools/list`
depends on no catalog: it is always the three tools `read`, `write` and `destructive` (`toolsList()`), with a generic
`{operation, arguments}` input schema, the envelope as output schema and annotations by effect.

### 2.2 What the three adapters do

Each adapter translates between its wire transport and `tool.handle(binding, { operation, arguments }, context)`:

- **CLI (`runCli` in `src/cli.ts`).** Resolves leading command words to the longest matching operation or group id
  (`member show` → `member_show`), handles `--help`/`-h` and `--version`/`-V` (refusing them in `--json` mode with a
  hint pointing to `schema`, `binding-cli 5.2`), parses flags and positional operands (`binding-cli 2.2`), reads
  `--input` from inline JSON, a file or `-` (stdin, refused when `stdinIsTty` is true), refuses control arguments inside
  `--input` documents (`CONTROL_IN_DOCUMENT`, `binding-cli 7.3.1`), checks for conflicts between argv and `--input`
  (`INPUT_CONFLICT`), fills absent arguments from `cli.env` (recording them in `context.filled` so constraints only test
  caller-supplied arguments), and calls `tool.handle("cli", ...)` or `tool.handleBatch(...)`. It maps `ok` and
  `error.refused` to exit codes `0`, `1` and `2` (`binding-cli 6.1`).
- **HTTP (`fetchHandler` in `src/http.ts`).** Serves `GET /.well-known/api-catalog` (RFC 9727 linkset to
  `{base}/openapi.json`) and `GET {base}/openapi.json`. For operation routes under `{base}`, it enforces `POST`,
  `Content-Type: application/json` (when the body is non-empty), and an empty query string (`binding-http 2.2`), runs the
  optional `authenticate` hook (returning HTTP 401 with `AUTHENTICATION_REQUIRED` and `WWW-Authenticate` on refusal),
  maps `/a/b` to `a_b`, checks `input.maxBytes` before JSON parsing (HTTP 413), and passes `{ operation, arguments }` to
  `tool.handle("http", ...)`. Envelopes map to HTTP 200 (or 202 when the operation declares `async`), or to the HTTP
  status of the error code's condition (Table T3 in `httpStatus`, with `Retry-After` on 503 when `retryAfter` is set).
  Streams return `200 OK` with `Content-Type: text/event-stream`.
- **MCP (`mcpHandler` in `src/mcp.ts`).** Speaks JSON-RPC 2.0 for `initialize` (revisions `2026-07-28` and
  `2025-11-25`, with server `instructions` naming `read` with `{"operation": "schema"}` and, at L2,
  `{"operation": "skills_show"}`), `ping`, `tools/list` and `tools/call`. There are three MCP tools, named by effect:
  `read`, `write` and `destructive`, each taking `{operation, arguments}`. A call is resolved in the order of
  `binding-mcp 2.1.2`: an unknown tool name is JSON-RPC error `-32602` with an `OPERATION_NOT_FOUND` envelope as `data`
  (`expected` the three tool names); a missing or non-string `operation` is `INPUT_INVALID` (`MISSING_ARGUMENT` or
  `INVALID_VALUE`, `field` `/operation`); an operation id the catalog lacks, or a group, is the ordinary
  `OPERATION_NOT_FOUND` or `OPERATION_REQUIRED` envelope; an operation called through the tool of another effect is
  refused with `INPUT_INVALID`, reason `WRONG_TOOL`, `field` `/operation`, and a hint that is the same step, so its
  rendering goes through the right tool. Operations run through
  `tool.handle("mcp", ...)` and return the envelope in both `result.structuredContent` and `result.content[0].text`,
  with `isError: envelope.ok !== true`. `renderMcpStep(catalog, step)` renders a step into that call.

## 3. How protocol exchanges map onto handler results

Handlers return an `Effect` yielding either raw output `data` or `answer(data, extras)` (`Answer<D>`), or failing with a
`ToolFailure` created by `DefinedError.fail(details)`. The core constructs the envelope, `meta` fields, projections and
follow-up steps (`meta.next`) uniformly across all bindings.

### 3.1 Destructive operations: the `{ plan, commit }` two-halves design

A destructive operation (`effect: "destructive"`) takes a `DestructiveHandler<Args, D, F>` with two methods (`src/operation.ts`,
`src/core.ts`):

- `plan(args, context)` computes the preview without changing state and returns `Plan<D>`: `{ data, effects, digest?,
  staleMessage? }`. Its type omits `committed`, `planDigest` and `effects` from `data` so the handler cannot set them
  inconsistently.
- `commit(args, plan, context)` executes the previewed plan and returns the report data (without `committed` and
  `planDigest`).

In `execute` (`src/core.ts`), the core always runs `plan(values, context)` first—both on a preview request and on a
commit request:

1. From the returned `Plan`, it takes `plan.digest` (when a remote backend computed one) or computes
   `planDigest({ operation, arguments: previewArgs, effects: plan.effects, data: plan.data })` (`src/plan.ts`, `sha256:`
   plus lower-case hex SHA-256 of RFC 8785 JCS canonical JSON, implemented synchronously in pure TypeScript with no
   external crypto or I/O dependency).
2. If `values.commit !== true`, it returns a preview envelope: `data` has `{ ...plan.data, committed: false, planDigest:
   digest, effects: plan.effects }`, and `meta.next[0]` is the commit step `{ operation, arguments: { ...previewArgs,
   commit: true, planDigest: digest }, reason: "carry out exactly this plan" }` (`core 7.5.2`).
3. If `values.commit === true`, it compares `values.planDigest` against `digest`. On mismatch, `commit` is never called;
   the core refuses with `PLAN_STALE` (`field: "/planDigest"`, `received`, a recovery `hint` and `meta.next[0]` set to a
   fresh preview step). On match, it runs `commit(values, plan, context)` and merges `{ ...plan.data, committed: true,
   ...result.data }`.

Because `commit` and `planDigest` are in the operation's `input`, `constraintFailure` automatically enforces their
mutual `requires` relation (`core 7.5.1`) before `execute` runs.

### 3.2 Paging and field selection

- **Paging (`core 8.1`).** A paged handler returns `answer(data, { page: { returned, nextCursor?, total? } })`. When
  `nextCursor` is present, `successEnvelope` appends `{ operation, arguments: { ...validated.echo, cursor: nextCursor },
  reason: "the next page" }` to `meta.next`. Using `validated.echo` (the caller's explicit arguments without filled
  defaults) keeps the step minimal and faithful to what the caller sent. If a handler detects that filter arguments
  changed across a cursor, it fails with `CoreErrors.CURSOR_INVALID.fail({ reason: "ARGUMENTS_CHANGED", field: "/cursor",
  ... })`.
- **Field selection (`core 8.2`, Annex F).** When a report output declares `fields: { records, keep?, paths, default? }`,
  `validate` resolves the active path list (`document.fields ?? fields.default`), unions it with `fields.keep`, and
  stores `kept` on `Validated`. After the handler succeeds, `successEnvelope` calls `project(data, records, kept)`
  (`src/fields.ts`), which walks to the RFC 6901 pointer `records`, builds a prefix trie of the parsed field steps
  (`parseFieldPath`), projects every record object (preserving array order and `null` cut nodes, Annex F4), and records
  `meta.fields = kept`.

### 3.3 Accepted work and monitors

- **Start operation (`core 9.1`).** An operation with `async: { monitor, reason? }` must return `answer(data, { work: {
  id } })` on success (returning no `work` is an `INTERNAL` failure). `successEnvelope` sets `meta.work` to `{ id,
  state: "working" }` and unshifts the monitor step `{ operation: monitor, arguments: { [workArgument]: id, wait: true },
  reason }` onto `meta.next`, where `workArgument` is the monitor operation's single required argument (such as
  `deployment` on `deploy_status`).
- **Monitor operation (`core 9.2`).** When a monitor returns `answer(data, { work: { id, state } })` with `state:
  "working"` and the request did not pass `wait: true`, `successEnvelope` unshifts the `wait: true` step onto
  `meta.next`. When a monitor fails with a `TIMEOUT` condition code (such as `DEPLOYMENT_TIMEOUT`) and includes `work` in
  its failure details, `operationFailure` adds `{ operation, arguments: validated.echo, reason: "wait again" }` to
  `meta.next` and preserves partial `data` and `meta.work` on the failure envelope.

### 3.4 Streams

An operation with a `stream` output receives `context.emit(event)` (`src/core.ts`). `handle` creates an async queue
(`channel()`) and races the running handler against the first `context.emit` call:

- If the handler finishes without calling `context.emit` and its envelope is a refusal (`error.refused: true`), `handle`
  returns `{ kind: "envelope", envelope }` so the binding reports a normal refusal (HTTP 4xx/5xx, CLI exit 2) without
  starting a stream (`core 10.3`).
- Once `context.emit` is called—or the handler completes with a success or a non-refusal failure (`error.refused:
  false`) without emitting events—the queue pushes the `start` line (`type: "start"`, contract and tool metadata), each
  `{ type: "event", data }` line, and finally `{ type: "end", result: envelope }`.

### 3.5 CLI batches

`handleBatch` (`src/core.ts`, `binding-cli 7.5`) checks that the operation declares `input.batch: true` and a batch
output, verifies `1 <= items.length <= maxItems` (`INPUT_INVALID` with `EMPTY` or `INPUT_TOO_LARGE` with
`TOO_MANY_ITEMS`), and runs `validate` on every item first. Any step-2 or step-3 refusal on item $i$ prefixes pointers
with `/${i}` (`underItem`) and refuses the whole batch before item 0 executes. During execution, items run sequentially;
each success records `{ index, status: result.extras.unchanged ? "unchanged" : "written", data }`. The first runtime
failure records `{ index, status: "failed", error }`, marks all remaining items `{ index, status: "skipped" }`, and
returns a `BATCH_INCOMPLETE` failure envelope carrying `{ items }` in `data` and the batch output name in `meta.output`.

### 3.6 Idempotency store

`executeOnce` (`src/core.ts`, `core 7.4`) runs when the request carries a string `idempotencyKey` and the tool has an
`IdempotencyStore`. It scopes the key to `JSON.stringify([operationId, context.caller ?? null, key])` (`core 14.4`) and
computes a canonical fingerprint (`sortedJson`) of the validated arguments with `idempotencyKey` removed:

- `store.reserve(scope, fingerprint)` atomically reserves the key or returns `{ kind: "held", fingerprint, answer }` if
  already in flight or settled.
- When held with the same fingerprint, `executeOnce` awaits and returns the first request's `answer` promise (so
  concurrent duplicates also share one execution). When held with a different fingerprint, it refuses with
  `IDEMPOTENCY_KEY_CONFLICT`.
- After the first execution finishes, if the resulting envelope is a refusal (`error.refused: true`), or the execution
  threw and became an `INTERNAL` envelope, `store.release(scope, envelope)` frees the key and settles its waiters with
  that envelope; otherwise `store.settle` resolves the stored promise with the envelope. The scope is
  `[tool, operation, caller, key]`.

## 4. What is checked at declaration time

The package fails fast when modules load (`defineError`, `defineOperation`, `defineTool`) so malformed catalogs cannot
reach production:

- **`defineError` (`src/codes.ts`):** checks that `code` is either a core code or matches `<SUBJECT>_<CONDITION>`
  (`core 6.2.1`), and rejects `retryable` when specified on a core code or on any condition other than `FAILED`,
  `INCOMPLETE` or `TIMEOUT` (`core 6.2.3`).
- **`deriveArgument` and `argumentEntries` (`src/operation.ts`):** checks lower camelCase argument names not ending in
  `Id` (`core 4.1.4`), rejects reserved CLI flag names (`json`, `input`, `help`, `version`, `core 4.3.3`), requires
  non-empty `description` (`help`), checks `cli.count` (only on a non-repeatable `integer`) and `boolean` defaults
  (must not default to `true`), and checks that shared or reserved arguments keep their tagged name and value type.
- **`defineOperation` (`src/operation.ts`):** checks the operation id grammar and 64-character limit (`core 4.1.1`),
  rejects the reserved prefixes `schema` and `skills` (`core 4.1.3`), enforces that `idempotency` is declared if and
  only if `effect` is `"write"` or `"destructive"` (`core 7.3`), requires `{ plan, commit }` plus `commit` and
  `planDigest` inputs on `destructive` operations (`core 7.5.1`), requires at least one output and at least one example
  (`core 12.5`), allows at most one stream output, rejects `idempotencyKey` on stream operations, and rejects `batch` on
  `destructive` operations (`binding-cli 7.5.1`).
- **`buildCatalog` and `defineTool` (`src/catalog.ts`, `src/tool.ts`):** checks kebab-case tool name (`core 5.6`),
  requires at least one guide at `level: "L2"` (`core 12.8`), rejects duplicate operation ids or an id that is both a
  group and an operation (`core 4.1.2`), rejects conflicting definitions of the same `sharedArgument`, checks that no
  operation id has more words than `pathShape` has labels (Annex S2 rule 16), requires a summary in `groups` for every
  group prefix, rejects an explicit `fields` argument when an output already implies it (`core 12.5.1`), validates every
  operation's `examples` through `validate` (Annex S2 rule 11), verifies that every `async.monitor` is a `read`
  operation of the tool taking `wait` and `timeout` (`core 9.1`), requires an `idempotency` store on `defineTool` when
  any operation takes `idempotencyKey` (`core 7.4`), and checks that every error code listed on an operation is in the
  error registry.

## 5. How tests hold the package to the specification

Five test suites in `packages/atip/test/` pin the implementation to `spec/2`, `schema/2` and `examples/2`:

1. **Exchange replay (`test/exchanges.test.ts`).** Rebuilds the reference tool `acme` (`test/acme.ts`) with
   `defineOperation` and `defineTool` and replays every recorded session in `examples/2/cli/`, `examples/2/http/` and
   `examples/2/mcp/` through `runCli`, `fetchHandler` and `mcpHandler`, comparing every envelope, exit code, HTTP status
   and header, SSE stream event, and MCP JSON-RPC response or progress notification against the normative examples.
2. **Catalog equality (`test/catalog.test.ts`).** Queries `acme`'s `schema` operation for every `schema-<kind>-acme*.json`
   file in `examples/2/core/` (`tree`, `group`, `operation`, `schemas`, `errors`, `error`, `warnings`, `warning`) and
   asserts exact structural JSON equality.
3. **Wire parity (`test/wire-parity.test.ts`).** Bundles `schema/2/*.schema.json`, compiles them through
   `z.fromJSONSchema`, runs `scripts/check-2.ts`, and verifies that the hand-written zod shapes in `src/wire.ts` (`Wire`)
   and `@journeykit/atip/validate` reach the exact same pass/fail verdict on every valid and invalid document across
   `examples/2/{core,cli,http,mcp}` ([D47](../decisions/D47-zod.md)).
4. **Adapter edge cases (`test/adapters.test.ts`).** Covers CLI `--input` framing, control arguments inside `--input`,
   argv/`--input` conflicts, comma lists, constraints, NDJSON batches on stdin, `--input -` on a TTY, `--help` and
   `--version` in text and `--json` modes, HTTP body size limits, MCP framing errors and stdio transport, and package-computed
   plan digests.
5. **Handler type safety (`test/define-types.test.ts`) and smoke (`smoke.mjs`).** `bun run typecheck` verifies with
   `@ts-expect-error` that undeclared error failures, wrong output shapes, and unknown argument accesses do not compile;
   `bun run smoke` runs the built `dist/` package on both Node and Bun.

## 6. Known limits

- **No idempotency replay on stream operations.** `defineOperation` refuses an operation that declares both a `stream`
  output and `idempotencyKey`: the core does not buffer and replay stream event sequences.
- **Simple word matching for `schema` with `search`.** `search` (`src/catalog.ts`, `core 12.7.1`) splits the query on
  non-alphanumeric characters into words longer than two characters and ranks operations by how many query words prefix-match
  words in the operation's id or summary (ties broken by catalog order).
- **Default CLI text mode is indented JSON.** When `--json` is omitted on the CLI, `writeEnvelope` (`src/cli.ts`)
  prints `skills_show` guide text directly, calls `spec.text(data)` when the operation provides a custom formatter (or
  raw bytes for an `artifact`), and otherwise prints `JSON.stringify(data, null, 2)` on stdout and `<tool>: <message>`
  (plus `hint: <text>`) on stderr.
