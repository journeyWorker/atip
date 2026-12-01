# Examples for atip/2

Documents and recorded exchanges that `scripts/check.ts` checks, run by `scripts/validate.sh`. Everything outside an
`invalid/` directory must pass; everything inside one must be rejected, and the checker prints the first reason. A
document is read with zod (`z.fromJSONSchema` over the schemas in `schema/`, their cross-file `$ref`s bundled), then
through the rules a schema cannot state. The checker is a non-normative tool that tests documents; the specification
(`spec/`) defines conformance.

```
examples/
  core/          the documents of the core: `schema` answers, envelopes, streams, input documents
  cli/           recorded exchanges of the CLI binding, and `--input` framing documents
  http/          recorded exchanges of the HTTP binding
  mcp/           recorded exchanges of the MCP binding
  <each>/invalid/  one broken rule per file
```

## Plan digest vectors

`plan-digest/` holds the test vectors of the plan digest `spec/core.md` 7.5.2 recommends: each file has a `plan`, its RFC 8785
(JCS) text in `canonical`, and its `digest`, `sha256:` and the lower-case hexadecimal SHA-256 of that text. They bind no tool
that computes its digest another way (the form is a SHOULD). `scripts/plan-digest.ts` recomputes them in `scripts/validate.sh`,
and the Rust crate `atip` and its test `plan_digest_vectors` run them against `atip::jcs` and `atip::plan`. The expected values were
computed with two implementations other than `scripts/plan-digest.ts`.

## The reference tool: `acme`

`acme` 1.0.0 is a synthetic tool that claims ATIP 2.0 CLI L2, HTTP L2 and MCP L2. Its **CLI catalog** is the reference,
in `core/schema-*`: the full one, with every `cli` member and the batch of `member_tag`. The checker derives the catalog
of the other bindings from it by the rule of `spec/core.md` 12.2.2: no `cli` member, no `input.batch`,
`input.maxItems` or batch output, and no operation with a `path` argument unless the binding shares a file system with
its caller. The HTTP catalog therefore lacks `lint`; the MCP examples run over stdio, so theirs keeps it.

| Operation | What it witnesses |
|---|---|
| `member_list` | paging (`limit`, `cursor`, `all`), field selection with nested, bracketed and map-key paths, a shared argument (`team`), a constraint |
| `member_show`, `member_export`, `member_roster` | a record with a nullable member, records under `/items/items` and under the escaped pointer `/member~1list`, a nullable report |
| `member_find` | a domain pattern with `\P{White_Space}` |
| `member_select` | a comma list (`cli.commaList`), an enum list, a required repeatable argument |
| `member_tag` | a validator and its `rejects`, a domain, and the CLI batch with its report |
| `member_purge` | a `destructive` operation: preview, commit, `PLAN_STALE` |
| `deploy_start`, `deploy_status` | accepted work and its monitor (`wait`, `timeout`), an idempotency key, the code of each ending |
| `build` | a stream (NDJSON, SSE, progress notifications) with a count argument |
| `page_label` | `dryRun`, an extension member (`x-acme`), `STORE_UNAVAILABLE` (retryable refusal) |
| `filter_test` | a `json` argument whose domain admits `true`, `false` and objects; a number bound of `1e20` |
| `lint` | a `path` argument with a default, left out of the HTTP catalog |
| `deploy_history` | a plain read with a required argument whose placeholder is not its name |
| `schema`, `skills_show` | the self-description and the guide as ordinary operations of the catalog |

## `core/`

The file name says what a file is:

| Name | Checked as |
|---|---|
| `schema-<kind>-acme[.<operation>]…json` | a `schema` answer: `catalog.schema.json`, then the catalog rules (Annex S2), the registries, and that an `error`, `warning` or search answer agrees with the catalog |
| `report-*.json` | an envelope: `envelope.schema.json`, then the rules over `error`, `meta.next`, hints, paging, preview and commit, accepted work and projection, against the reference catalog |
| `stream-*.ndjson` | a stream: `stream-line.schema.json`, order, agreement of the `start` and `end` lines, events against `eventRef` |
| `input-acme.<operation>.<case>.json` | an input document: the operation's derived `Input` schema, its requirements and constraints; an argument at its default value is not given |
| `schema-<kind>-<other tool>.json` | a `schema` answer of another tool (`schema-warnings-bare.json`, an empty warning registry): judged by `catalog.schema.json` alone, and left out of the reference catalog |

Every document in `core/` that is not an input document is stored compact. The scenario names (`report-acme-member_list-page-1`)
are what the exchanges of the bindings refer to.

## Recorded exchanges

A file in `cli/`, `http/` or `mcp/` is one JSON object, one **session**: requests in order, with the answers.

```json
{"binding": "http", "tool": "acme", "title": "…", "base": "/api", "exchanges": [ … ]}
```

`base` is the URL prefix of an HTTP deployment (it never holds a version), and `"transport": "stdio"` marks an MCP server
that shares a file system with its caller. Each exchange has a `request` and a `response`, and two optional members:

- `scenario`: the name of a document in `core/` (`report-…` or `stream-…`). The envelope the exchange records must equal
  that document on every binding: the same answer on three transports. A refusal that lists `expected` ids differs
  between catalogs (the HTTP catalog has no `lint`) and names none.
- `from`: `{exchange, next}` says that the request is the rendering (Table T9) of `meta.next[next]` of the answer of
  exchange `exchange`. The checker renders the step and compares: a caller needs the binding rules, not the tool.

**CLI.** `request.argv` holds the words after the tool name. `response` is `{exit, stdout, stderr?}`; `stdout` is the list
of the documents printed, one per line: one envelope, or the lines of a stream. The checker reads `argv` with the catalog
(shorts, `cli.position`, comma lists, counts, `--input`, `--commit`, …) to learn the input document the tool received, so
that it can check a `field` pointer and the request a preview was made for. The exit must be the one of Table T3, and the
flag form and `--input` must give one answer. Files named `input-acme.<operation>.<case>.json` hold a value of `--input`,
checked against `cli-input.schema.json` and the operation's `Input`.

**HTTP.** `request` is `{method, path, headers, body}` and `response` is `{status, headers, body}`. Header names are
lower case. `body` is the parsed JSON value; for a server-sent stream it is the text of the event stream, one `event:` and
one `data:` line per stream line. A string where a document is expected stands for text that is not JSON; a request
without `body` sent none; a request has a body when it carries a length above 0 or any `transfer-encoding` header (an empty
chunked body is `""` with that header). The session's `authentication` is `{credentials, open}`: the `Authorization` values the
deployment accepts, and the operations that answer a request without a caller. A request is answered for the first step
of Table T10 it fails, in the table's order, so a request with two faults shows their precedence
(`precedence.json`); every `401` `MISSING` answer of a session is one answer, whether the route is unknown or the operation closed (`enumeration.json`, binding-http 4.3.3); without `authentication` the deployment takes no credential. The status must follow Table T3 and
T10, `401` carries a `WWW-Authenticate` that follows RFC 6750 when it is Bearer and `405` carries `Allow: POST` (`Allow: GET, HEAD` on the two discovery routes).
`openapi.json` records `GET` and `HEAD` on `{base}/openapi.json` and the api-catalog, with a query string or a body that
they ignore, and a `401` to an expired credential presented there.

**MCP.** `request` and `response` are JSON-RPC objects of MCP `2026-07-28`: every request carries its protocol version,
the client's capabilities and its info in `params._meta`, and every result has `resultType: "complete"` and the server's
info in `_meta`; there is no `initialize`. The server has three umbrella tools by effect, `read`, `write` and
`destructive`; a `tools/call` request holds `params.name` (the effect of the operation), `params.arguments` as
`{operation, arguments}` and optionally `params._meta.progressToken`. A result holds `content` (one text block), `structuredContent` and `isError`;
the text block must hold the same JSON, compact. An operation of another effect is `INPUT_INVALID`, reason `WRONG_TOOL`; an unknown operation or a group is an ordinary
failure result; an unknown MCP tool name is a JSON-RPC error `-32602` whose `data` is the failure envelope. `notifications` lists the `notifications/progress` messages sent before the response, in order. `tools-list.json`
records `server/discover` (its `instructions`), the fixed `tools/list` with its caching hints, a request of another
revision refused with `-32022`, and an `initialize` refused with `-32602`. A step is rendered to the tool of the
target's effect.

## What the checker derives

The checker holds the derived surfaces equal to the function of the catalog, so that nobody writes them. (The MCP `tools/list` is not derived: it is the same fixed list of three tools for every catalog.)

| Surface | Derivation the checker applies |
|---|---|
| `Input` | an object, `additionalProperties: false`, one property per argument (`valueType`, `possibleValues`, `domain`; an `integer` also within ±(2^53−1); `help` as `description`; `default`; an array of that for a repeatable argument), `required` the required ones |
| OpenAPI | per operation in catalog order one `post`: `operationId`, `summary`, `description` (`effectNote`), `x-atip-effect`, `x-atip-idempotency`, `requestBody` (`Input`), a success response (`202` for `async`, a `text/event-stream` with `x-atip-stream` for a stream) and one failure response per HTTP status the operation's codes and the implied ones map to; `components.schemas` holds `FailureEnvelope` and each operation's schemas as `<operation>.<Name>` |

## `invalid/`

Each file breaks one rule and the name says which. The rules a script can check, with a witness in each directory:

| Rule | Where |
|---|---|
| `refused` against the condition of the code and the registry; no `data` on a refusal; `retryable` against the registry | `core/invalid/report-failure-refused-*`, `-refusal-with-data`, `-retryable-mismatch` |
| a code name of atip/1 (`USAGE`, `UNKNOWN_COMMAND`, `COMMAND_REQUIRED`, `OPERATION_REUSED`) in an envelope or a registry | `core/invalid/report-failure-code-*`, `schema-errors-acme.code-*` |
| a step validates against the target's `Input`; no step with `missing` in `next`; a hint's `missing` and `arguments` | `core/invalid/report-acme-member_list-next-*`, `report-failure-hint-*` |
| a `field` pointer resolves in the input document, or names a declared argument the document lacks | `core/invalid/report-failure-field-unresolved`, `cli|http|mcp/invalid/field-not-in-document` |
| paging: `nextCursor` and the step with `cursor` come together | `core/invalid/report-acme-member_list-page-*` |
| preview and commit; the stale plan leads with the preview | `core/invalid/report-acme-member_purge-*`, `report-failure-acme-member_purge-stale-*` |
| accepted work: `meta.work`, the monitor step, the table of wait outcomes | `core/invalid/report-*deploy_start-accepted-*`, `report-*deploy_status-*` |
| streams: order, agreement of start and end, event schema | `core/invalid/stream-*` |
| the catalog: Annex S2, the registries, members at their default | `core/invalid/schema-*` |
| the contract schemas: the 1.x shapes (`meta.command`, `{command, argv}` steps, a string hint, `exit`) | `core/invalid/report-*` |
| each binding's table: exit, status, `isError`, framing, OpenAPI equal to the derivation, `tools/list` equal to the fixed list, progress | `cli|http|mcp/invalid/*` (MCP: the fixed `tools/list`, the effect-to-tool rule, `WRONG_TOOL`, `-32602`) |
| MCP `2026-07-28` alone: no `initialize`, `resultType` on every result, `-32022` for another revision | `mcp/invalid/initialize-*`, `result-type-missing`, `other-version-answered` |
| the order of HTTP Table T10: a request with two faults is answered for the earlier step; an open operation answers without a credential | `http/invalid/precedence-*` |
| the `401` answers of steps 5 and 6 are one answer; the `WWW-Authenticate` of a `401` follows RFC 6750 | `http/invalid/enumeration-differs`, `status-401-missing-*`, `challenge-*` |
| the group's `OPERATION_REQUIRED` names the group in `meta.operation`; `idempotencyKey` is bounded | `core/invalid/report-failure-acme-operation-required-without-group`, `input-acme.deploy_start.key-*` |
| a credential presented on a discovery route is read as on any other route (HTTP binding 5.2.2) | `http/invalid/openapi-invalid-credential-200` |
| the same answer on three transports, and the rendering of a step | `…/invalid/scenario-envelope-differs`, `next-step-not-rendered` |

Check that every example is as valid as it says with `TMPDIR=<scratch dir> scripts/validate.sh`.
