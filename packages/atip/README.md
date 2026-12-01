# @journeykit/atip

The [atip/2](https://github.com/journeyWorker/atip) contract (contract version `2.0`) for TypeScript tools built on
Effect 4 and zod 4. You declare each operation once with `defineOperation` and a zod object (`z.object`) as its input.
`defineTool` derives the catalog, the input and output JSON Schemas, the error and warning registries and the OpenAPI
3.1 document from those declarations, and serves them through one transport-free core over the CLI (`runCli`), HTTP
(`fetchHandler`) and MCP (`mcpHandler`, three tools named by effect: `read`, `write`, `destructive`) bindings.

**Status: 0.3.0 (unreleased).** 0.3.0 cuts over from `atip/1` to `atip/2`; no `atip/1` API remains in the package. Tools
on `atip/1` stay on `@journeykit/atip` 0.2.

## Install

```sh
bun add @journeykit/atip effect zod
```

`effect` (^4.1.1) is a peer dependency: your tool and this package share one copy of Effect, and handlers return an
`Effect` whose error channel is typed to the operation's declared errors and the twelve core codes (`CoreErrors`). `zod`
(^4.6.7) is a dependency: declare inputs and outputs with zod 4. The package ships ESM JavaScript with `.d.ts` files and
runs on Node 22 or later and on Bun.

## A tool in one file

Define an operation with `defineOperation`, assemble the tool with `defineTool`, and hand the tool to `runCli`,
`fetchHandler` or `mcpHandler`.

```ts
import { Effect } from "effect";
import { z } from "zod";
import { defineError, defineOperation, defineTool, fetchHandler, mcpHandler, report, runCli } from "@journeykit/atip";

// <SUBJECT>_<CONDITION>: NOT_FOUND fixes refused: true, retryable: false (core 6.2)
const MemberNotFound = defineError({
  code: "MEMBER_NOT_FOUND",
  meaning: "No member has this number",
  fix: "List the members with member_list",
});

const memberShow = defineOperation(
  {
    operation: "member_show",
    summary: "Show one member",
    effect: "read",
    input: z.object({
      number: z.int().meta({ description: "The member's number", cli: { position: 0 } }),
    }),
    outputs: [report("Member", z.object({ number: z.int(), name: z.string() }))],
    errors: [MemberNotFound],
    examples: [{ number: 7 }],
  },
  (args) =>
    args.number === 7
      ? Effect.succeed({ number: 7, name: "Ada" })
      : MemberNotFound.fail({ message: `no member ${args.number}`, field: "/number" }),
);

export const acme = defineTool({
  name: "acme",
  version: "1.0.0",
  level: "L1",
  groups: { member: "Members of the roster" },
  operations: [memberShow],
});

// Serve it on one binding per entry point.

// cli.ts: `acme member show 7 --json` (exit status 0, 1 or 2)
process.exitCode = await runCli(acme, process.argv.slice(2));

// http.ts: POST /member/show with {"number": 7}, GET /openapi.json, GET /.well-known/api-catalog
export const fetch = fetchHandler(acme);

// mcp.ts, over stdio: newline-delimited JSON-RPC on stdin and stdout
await mcpHandler(acme, { stdio: true }).serveStdio(process.stdin, (line) => process.stdout.write(line));
```

`packages/atip/smoke.mjs` runs this tool across all three bindings on Node and on Bun.

## Declaring arguments

Each property of an operation's `input` (`z.object`) becomes an argument object in the catalog (`core 12.5.1`). Its name
must be lower camelCase (`^[a-z][a-z0-9]*([A-Z][a-z0-9]*)*$`), must not end in `Id` (`core 4.1.4`), and must not be one
of the reserved CLI flag names `json`, `input`, `help` or `version` (`core 4.3.3`). Every non-reserved argument requires
help text via `.describe("...")` or `.meta({ description: "..." })`.

```ts
import { z } from "zod";
import { jsonArgument, pathArgument, reserved, sharedArgument } from "@journeykit/atip";

const team = sharedArgument("team", z.string().meta({ description: "The team", cli: { short: "t" } }));

const input = z.object({
  team,
  number: z.int().min(1).meta({ description: "The member's number", cli: { position: 0 } }),
  tag: z
    .array(z.string().regex(/^[a-z][a-z0-9-]*$/u))
    .meta({ description: "A tag the member carries", cli: { commaList: true } }),
  role: z
    .array(z.enum(["owner", "maintainer", "member"]))
    .optional()
    .meta({ description: "A role the member holds", cli: { commaList: true } }),
  verbose: z
    .int()
    .min(0)
    .max(2)
    .default(0)
    .meta({ description: "Detail per step (at most 2)", cli: { short: "v", count: true } }),
  file: z
    .array(pathArgument())
    .default(["acme.yaml"])
    .meta({ description: "The files to check", cli: { position: 1, variadic: true } }),
  filter: jsonArgument({ type: ["object", "boolean"] })
    .optional()
    .meta({ description: "A filter object or boolean", cli: { valueName: "FILTER_JSON" } }),
  dryRun: reserved.dryRun,
});
```

- **Value types and domains.** The package reads `z.toJSONSchema(schema, { io: "input" })` to derive `valueType`,
  `possibleValues` (for `z.enum([...])`), and `domain` (`minimum`, `maximum`, `exclusiveMinimum`, `exclusiveMaximum`,
  `multipleOf`, `minLength`, `maxLength`, `pattern`). Use `pathArgument()` for `valueType: "path"` and
  `jsonArgument(domain?)` for `valueType: "json"` (any non-null JSON value checked against `domain`).
- **Required, optional and defaults.** A field is `required: true` unless wrapped in `.optional()` or `.default(value)`.
  A `boolean` argument (`z.boolean().optional()`) and a `cli.count` integer argument are always optional and default to
  `false` and `0`. A runtime-computed default is declared with `.optional()` and `.meta({ defaultNote: "..." })`.
- **CLI metadata (`CliFacts`).** Pass `.meta({ cli: { ... } })` for CLI-only facts (`binding-cli 2.3`): `position`
  (0-based positional operand index; absent means a `--kebab-case` option flag), `variadic` (`true` on the last
  positional array operand), `short` (single ASCII letter), `valueName` (placeholder in `--help`; omitted when equal to
  the upper-case snake name), `env` (environment variable fallback), `commaList` (split argv and `env` values on `,`),
  and `count` (each `--flag` increments an integer from `0`).
- **Shared arguments.** `sharedArgument(name, schema)` tags a schema so every operation using it under `name` lists
  `"name"` by string in `operation.arguments` and shares one definition in `tree.arguments` (`core 12.3`).
- **Reserved arguments.** `reserved` provides the fixed-shape reserved arguments (`core 4.3.1`), listed by name in the
  operation document: `reserved.commit`, `reserved.planDigest`, `reserved.limit`, `reserved.cursor`, `reserved.all`,
  `reserved.dryRun`, `reserved.idempotencyKey`, `reserved.wait` and `reserved.timeout`. An operation that gives a
  reserved argument its own default or help text (such as `limit` with `.default(50)` or `timeout` with
  `.default("10m")`) declares a normal zod field under that name with the reserved value type instead. The `fields`
  argument is never declared in `input`; it is added automatically when an output declares `fields` (`core 12.5.1`).
- **Constraints and validators.** Pass stateless relations in `constraints` (`atLeastOne`, `exactlyOne`, `atMostOne`,
  `requires(name, require, values?)`, `forbids(name, forbid, values?)`) and custom stateless checks in `validators`
  (`{ arguments, error, description, rejects, check }`, `core 12.5.3`).

## Outputs, field selection and CLI batches

Every operation declares at least one output in `outputs` (`core 12.5.4`). An output's schema (`OutputSchema`) can be a
zod schema or a plain JSON Schema object (`JsonSchema`). When you pass a zod schema, `$defs` entries are lifted into the
operation's `schemas` map and rewritten to `#/schemas/<Name>`. When you pass JSON Schema objects that reference helper
definitions under `#/schemas/<Name>`, pass those helper schemas in the operation's `schemas` map.

```ts
import { z } from "zod";
import { artifact, report, stream } from "@journeykit/atip";

// A standard report, with optional field selection (core 8.2, Annex F)
const listOutput = report(
  "MemberListReport",
  z.object({
    team: z.string(),
    members: z.array(z.object({ id: z.int(), name: z.string(), email: z.string() })),
  }),
  {
    schemaVersion: "1.0",
    fields: {
      records: "/members",
      keep: ["id"],
      paths: ["name", "email"],
      default: ["name"],
    },
  },
);

// A stream output: the end result schema and the event schema (core 10)
const buildOutput = stream(
  "BuildResult",
  z.object({ artifacts: z.int() }),
  "BuildEvent",
  z.object({ step: z.string(), status: z.enum(["started", "done"]) }),
);

// A CLI-only artifact output: raw bytes in text mode, structured JSON in --json mode (core 12.5.4)
const bundleOutput = artifact("Bundle", "application/gzip", z.object({ sha256: z.string(), bytes: z.int() }));
```

- **Field selection (`fields`).** Declaring `fields: { records, keep?, paths, default? }` on a `report` output adds the
  reserved `fields` argument to the operation, checks requested paths against `paths` (and one key deep into map
  objects, Annex F3), projects each record at the RFC 6901 pointer `records`, and sets `meta.fields` to the kept paths.
- **CLI batches (`batch`).** A `read` or `write` operation can accept an array or NDJSON stream of input documents via
  `--input` on the CLI (`binding-cli 7.5`) by declaring `batch: { name, schema, when?, maxItems }` on `defineOperation`.
  Every item is validated through steps 1–3 before item 0 runs; if item $k$ fails at runtime, the batch stops and
  answers `BATCH_INCOMPLETE` with items $0 \dots k-1$ (`written` or `unchanged`), item $k$ (`failed`), and items $k+1
  \dots$ (`skipped`).

## Errors and warnings

A tool-defined error code follows `<SUBJECT>_<CONDITION>` (`core 6.2.1`), where the condition is one of the fifteen
condition words in `CONDITIONS`. The condition fixes `refused` (`true` for precondition refusals, `false` for
`FAILED`, `INCOMPLETE` and `TIMEOUT`) and the default `retryable` (`core 6.2.2`). Only `FAILED`, `INCOMPLETE` and
`TIMEOUT` codes may set `retryable` in `defineError`.

```ts
import { CoreErrors, defineError, defineWarning } from "@journeykit/atip";

export const MemberNotFound = defineError({
  code: "MEMBER_NOT_FOUND",
  meaning: "No member has this number",
  fix: "List the members of the team",
  reasons: {
    NEVER_EXISTED: { meaning: "No member ever had this number", fix: "member_list shows the numbers" },
    ARCHIVED: { meaning: "The member was archived", fix: "Ask the directory to restore it" },
  },
});

export const MemberArchived = defineWarning({
  code: "MEMBER_ARCHIVED",
  meaning: "The member was archived; the report shows it as it was when archived",
  fix: "Ask the directory to restore it, if it should be active",
});
```

- **Failing in a handler.** Call `MemberNotFound.fail({ message, reason?, field?, hint?, expected?, received?,
  suggestions?, details?, data?, next?, warnings?, work?, retryAfter? })` to return a typed `Effect` failure. If the
  error declares `reasons`, TypeScript restricts `reason` to its keys. On a refusal (`refused: true`), `data` and
  `meta.work` are never emitted (`core 5.4`, `9.3`); on an `UNAVAILABLE` refusal over HTTP, `retryAfter` sets the
  `Retry-After` response header (`binding-http 4.1`).
- **Core codes (`CoreErrors`).** Every handler's error channel also accepts `CoreErrors.<CODE>.fail(...)` (such as
  `CoreErrors.CURSOR_INVALID` or `CoreErrors.UNVERIFIABLE`, also exported as `Unverifiable` and `SkillNotFound`). To
  customise a core code's registry `meaning` or `fix`, pass your own `defineError({ code: "CURSOR_INVALID", ... })` in
  `defineTool({ errors: [...] })`.
- **Warnings.** Call `MemberArchived.warn(message, field?)` and attach the warning via `answer(data, { warnings: [...] })`
  or a failure's `warnings` detail. Pass all warning definitions to `defineTool({ warnings: [...] })` so `schema` can
  serve the warning registry.

## Answers, paging and next steps

A handler can return plain output `data` or wrap it in `answer(data, extras)` (`core 5.6`) to populate `meta`:

```ts
import { Effect } from "effect";
import { answer } from "@journeykit/atip";

// Inside a handler:
return Effect.succeed(
  answer(
    { team: args.team, members: [ada, grace] },
    {
      page: { returned: 2, nextCursor: "bWVtYmVyOjI", total: 3 },
      warnings: [MemberArchived.warn("member 3 was archived", "/number")],
      next: [{ operation: "member_show", arguments: { number: 1 }, reason: "the first member in full" }],
    },
  ),
);
```

When `page.nextCursor` is set, the core automatically appends a step `{ operation, arguments: { ...request, cursor:
nextCursor }, reason: "the next page" }` to `meta.next` (`core 8.1`). `AnswerExtras` also accepts `work`, `truncated`,
`context`, `coverage`, `output` (required when an operation declares more than one non-batch report output) and
`unchanged` (marks a CLI batch item as `status: "unchanged"`).

## Preview and commit for destructive operations

An operation with `effect: "destructive"` must include `commit: reserved.commit` and `planDigest: reserved.planDigest`
in its `input` and pass a two-part `{ plan, commit }` handler (`DestructiveHandler`, `core 7.5`):

```ts
const memberPurge = defineOperation(
  {
    operation: "member_purge",
    summary: "Delete member records of a team older than a date, after a preview",
    effect: "destructive",
    idempotency: "replay-safe",
    input: z.object({
      team,
      before: z.string().regex(/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/u).describe("Delete records dated before YYYY-MM-DD"),
      commit: reserved.commit,
      planDigest: reserved.planDigest,
    }),
    outputs: [
      report(
        "PurgeReport",
        z.object({
          team: z.string(),
          before: z.string(),
          committed: z.boolean(),
          planDigest: z.string().optional(),
          effects: z.array(z.object({ action: z.string(), target: z.string(), detail: z.string() })),
          deleted: z.int().optional(),
        }),
      ),
    ],
    examples: [{ team: "core", before: "2020-01-01" }],
  },
  {
    plan: (args) =>
      Effect.succeed({
        data: { team: args.team, before: args.before },
        effects: [{ action: "delete", target: "members/2019-12.jsonl", detail: "388 records" }],
        staleMessage: "the plan changed since the preview; nothing was deleted",
      }),
    commit: (args, plan) =>
      Effect.succeed({
        team: args.team,
        before: args.before,
        effects: plan.effects,
        deleted: 388,
      }),
  },
);
```

- When called without `commit: true`, the core runs `plan`, computes `planDigest` (`sha256:<hex>` over RFC 8785 JCS
  canonical JSON via `planDigest` / `canonicalJson`, unless `plan.digest` provides one from a backend), and returns a
  preview envelope with `committed: false`, `planDigest`, `effects`, and the commit step in `meta.next[0]`.
- When called with `commit: true` and `planDigest`, the core re-runs `plan` first. If the digest differs from
  `args.planDigest`, it refuses with `PLAN_STALE` before `commit` runs. If it matches, it runs `commit` and sets
  `committed: true` on the report.

## Accepted work and monitors

A long-running start operation declares `async: { monitor, reason? }` (`core 9.1`), where `monitor` names a `read`
operation in the same tool that takes `wait` (`reserved.wait`) and `timeout` (`reserved.timeout` or a custom string
argument named `timeout`):

```ts
// In deploy_start (declares async: { monitor: "deploy_status", reason: "wait for the deployment to end" }):
return Effect.succeed(
  answer({ deployment: "d-7f3a", environment: args.environment, state: "accepted" }, { work: { id: "d-7f3a" } }),
);
```

The core sets `meta.work` to `{ id: "d-7f3a", state: "working" }`, prepends the monitor step (`{ operation:
"deploy_status", arguments: { deployment: "d-7f3a", wait: true }, reason }`) to `meta.next`, and over HTTP returns status
`202 Accepted`. When the monitor operation answers with `work: { id, state: "working" }` and `wait` was not `true`, the
core also prepends the `wait: true` step to `meta.next`; when the monitor fails with a `TIMEOUT` code and includes
`work`, the core appends a `"wait again"` step (`core 9.2`).

## Streams

An operation with a `stream(name, resultSchema, eventName, eventSchema)` output receives `context.emit(event)` in the
second parameter of its handler (`OperationContext`, `core 10`):

```ts
(args, context) =>
  Effect.gen(function* () {
    yield* Effect.promise(() => context.emit({ step: "compile", status: "started" }));
    yield* Effect.promise(() => context.emit({ step: "compile", status: "done" }));
    return { artifacts: 2 };
  })
```

If the request is refused before the first event, the core returns a normal failure envelope (HTTP 4xx/5xx, CLI exit 2).
Once `context.emit` is called (or the handler finishes without refusing), the core emits a `start` item, each `event`
item, and an `end` item whose `result` is the final success or failure envelope:

- **CLI (`--json`):** NDJSON lines on stdout; exit status comes from `end.result`.
- **HTTP:** `200 OK` with `Content-Type: text/event-stream` (`event: start|event|end` and `data: <JSON>`).
- **MCP:** `tools/call` emits one `notifications/progress` per `event` when the caller supplies `_meta.progressToken`,
  and returns `end.result` as the `tools/call` result.

## Idempotency keys

Operations that take `idempotencyKey: reserved.idempotencyKey` require an `idempotency` store on `defineTool`
(`core 7.4`). The package ships `memoryIdempotencyStore()` for single-process tools and exports the `IdempotencyStore`
interface (`reserve`, `settle`, `release`) for persistent or multi-process backends:

```ts
const tool = defineTool({
  name: "acme",
  version: "1.0.0",
  level: "L2",
  operations: [...],
  idempotency: memoryIdempotencyStore(),
});
```

Keys are scoped to `[tool, operation, caller, idempotencyKey]` (`core 7.4`, `14.4`). Repeating a request with the same
key and normalized arguments replays the settled envelope; reusing the key with different arguments is refused with
`IDEMPOTENCY_KEY_CONFLICT`. If a request is refused (`error.refused: true`) or its run throws, its key is released so
the caller can fix the input and retry; requests waiting on the key with the same arguments get that answer, never
wait forever. A store of your own must do the same in `release(key, answer)`.

A key is 1 to 255 printable ASCII characters (no space, no control character; `^[!-~]{1,255}$`); any other is refused with
`INPUT_INVALID`, reason `INVALID_VALUE`, at `/idempotencyKey`.

## Adapters and derived surfaces

`defineTool` builds the full CLI catalog first and projects it per binding (`tool.catalog(binding, stdio?)`,
`core 12.2.2`). Every binding serves the built-in `schema` operation (`core 12.1`) and, at `level: "L2"`, `skills_show`
from `defineTool({ guides })` (`core 12.8`).

| Binding | Adapter & options | What the binding projects and derives |
|---|---|---|
| **CLI** | `runCli(tool, argv, io = processIo()): Promise<number>` | Keeps `cli` argument metadata, `artifact` outputs, `batch` outputs, and `path` arguments. Parses `<tool> <words...>`, flags, operands, `cli.env`, and `--input <JSON\|FILE\|->`. Prints one compact JSON envelope line (or NDJSON stream) with `--json`, or human text mode without `--json`. Returns exit status `0` (`ok: true`), `1` (`refused: false`), or `2` (`refused: true`). |
| **HTTP** | `fetchHandler(tool, { base?, authenticate?, open?, challenge? }): (Request) => Promise<Response>` | Drops `cli` metadata, `batch` outputs, `artifact` outputs, and any operation taking a `path` argument. Serves `POST {base}/<words>` with a JSON body, maps error conditions to HTTP status codes (Table T3; `202` for accepted async work), streams via `text/event-stream`, and serves `GET {base}/openapi.json` (`tool.openApi()`) and `GET /.well-known/api-catalog` (RFC 9727). A request is answered for the first step of Table T10 it fails: the method, the media type, the query string, the credential, the route, the caller, the size, the body. `authenticate` returns `{ caller }`, `{ refused: FailureDetails }` for a credential that is not valid (reason `INVALID` or `EXPIRED`), or `{ missing: FailureDetails }` for a request without one (reason `MISSING`); `open` lists the operations that answer a request without a caller (typically `schema` and `skills_show`), every other one answers it, and an unknown route, `401` with `AUTHENTICATION_REQUIRED` and `WWW-Authenticate: <challenge>`. |
| **MCP** | `mcpHandler(tool, { stdio?, caller? }): McpHandler` | Drops `cli` metadata, `batch` outputs, and `artifact` outputs; keeps `path` operations only when `stdio: true`. Speaks MCP revisions `2026-07-28` and `2025-11-25` (`initialize`, `ping`, `tools/list`, `tools/call`). `tools/list` (`tool.toolsList()`) is always the three tools `read`, `write` and `destructive`, each taking `{operation, arguments}` and serving the operations of its effect; discovery is `read` with `{"operation": "schema"}`. An operation called through another effect's tool is refused with `INPUT_INVALID`, reason `WRONG_TOOL`. Returns the envelope in both `structuredContent` and `content[0].text`. `mcp.handle(message, notify?)` answers one JSON-RPC message; `mcp.serveStdio(input, write)` serves newline-delimited stdio. |

With `authenticate`, a 401 carries `WWW-Authenticate`: `challenge` (a string, default `Bearer realm="<tool name>"`) for a
request that presents no credential, and for an invalid or expired one (RFC 6750 section 3) the same plus
`, error="invalid_token"` when the scheme is Bearer; give a Bearer `challenge` at least a `realm`. Another scheme is sent
as it stands. A request without a caller gets the same 401 for an unknown route and for a closed operation, naming no
operation.

You can also call the transport-free core directly with `tool.handle(binding, { operation, arguments }, context?)` and
`tool.handleBatch(operation, items, context?)`, and render a step of `meta.next` into a request of a binding with
`renderCliStep(step)`, `renderHttpStep(step, base)` and `renderMcpStep(catalog, step)`.

## Wire shapes and `@journeykit/atip/validate`

`Wire` holds the zod schemas for every normative wire contract in `schema/`: `envelope`, `success`, `failure`, `meta`,
`work`, `page`, `truncated`, `warning`, `error`, `detail`, `hint`, `step`, `registryEntry`, `reasonEntry`,
`warningEntry`, `schemaAnswer`, `catalogData`, `tree`, `treeEntry`, `group`, `operation`, `argument`, `cli`, `domain`,
`constraint`, `validator`, `output`, `input`, `schemas`, `errors`, `batchReport`, `batchItem`, `streamLine`, `start`,
`event`, `end`, `guide` and `cliInput`. `wireProblems(schema, value)` returns an empty array when `value` conforms, or
`"<RFC 6901 pointer> <message>"` strings when it does not.

For test suites, `@journeykit/atip/validate` exports pre-bound validators:

```ts
import {
  batchReportProblems,
  envelopeProblems,
  guideProblems,
  registryEntryProblems,
  schemaAnswerProblems,
  streamLineProblems,
  warningEntryProblems,
} from "@journeykit/atip/validate";
```

## Design and versions

The architecture and design trade-offs are documented in
[approaches/typescript.md](https://github.com/journeyWorker/atip/blob/main/approaches/typescript.md). Releases are
tagged `atip-ts-vX.Y.Z` and versioned independently of the specification and the Rust crates. `CONTRACT` is `"atip/2"`
and `CONTRACT_VERSION` is `"2.0"`.

## License

MIT
