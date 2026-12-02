# ATIP 2: CLI Binding (`atip/2`)

Status: **2.0.0-draft**, 2026-12-01. Normative binding for the command-line transport of `spec/core.md`.

Contents: 1 Scope and mapping summary · 2 Command words, argv grammar and argument `cli` metadata · 3 Output selection,
reserved flags and text mode · 4 Output channels and interactive limits · 5 Help, version, `schema`, `skills list` and
`skills get` · 6 Outcome and exit status · 7 `--input`, step rendering and batches · 8 Streams · 9 CLI design and
catalog rules · 10 Conformance and checker verification.

---

## 1. Scope and mapping summary

1.1. **Purpose.** This document specifies how an `atip/2` tool exposes operations as a command-line executable (`cli`
binding): how argv words and `--input` map to `{operation, arguments}`, how the response envelope or stream is printed
on stdout, how `ok` and `error.refused` map to process exit statuses, and how a caller renders a step `{operation,
arguments}` into argv.

1.2. **Summary of CLI mappings.**

| Aspect | Core (`spec/core.md`) | CLI binding | Section |
|---|---|---|---|
| Operation `members.get` (or root `schema`) | Operation id `[collection "."] verb` | Command words `<tool> members get` (or `<tool> schema`) | ATIP-0033 1 |
| Collection without verb or bare tool | Refused, `OPERATION_REQUIRED` | Exit 2, `OPERATION_REQUIRED` | ATIP-0033 1, ATIP-0011 1.1 |
| Unknown collection or verb word | Refused, `OPERATION_NOT_FOUND` | Exit 2, `OPERATION_NOT_FOUND` | ATIP-0033 1, ATIP-0011 1.1 |
| Target item `id`; `parent` | Reserved arguments `id` (`on: "item"`), `parent` | `id` is positional operand (`cli.position: 0`), or in `--input`; `parent` is `--parent <ID>`, or in `--input` | ATIP-0033 1, 4 |
| Query and non-control arguments | `where`, `sort`, `include`, and operation arguments | Flags (`--where <JSON>`, `--sort=-joinedAt,id`, `--include <JSON>`, `--for-agent`), positional operands (`cli.position`), or keys in `--input <JSON\|FILE\|->` | ATIP-0033 1 to 4, ATIP-0034 |
| Control arguments | `commit`, `planDigest`, `limit`, `cursor`, `all`, `fields` | Flags only (`--commit`, `--plan-digest`, `--limit`, `--cursor`, `--all`, `--fields a,b`); never in `--input` | ATIP-0033 4, ATIP-0034 3 |
| Output selection | Always envelope or stream | `--json`; without `--json`, text mode for a person (outside the protocol) | ATIP-0010 1 |
| Envelope | `{ok, data\|error, meta}` | With `--json`, one compact UTF-8 JSON line on stdout | ATIP-0010 2.1 |
| Outcome | `ok: true`; `error.refused: false`; `error.refused: true` | Exit 0; exit 1; exit 2 | ATIP-0011 1.1 |
| Stream | `start`, `event`, `end` items | With `--json`, NDJSON on stdout (one compact JSON line per item); exit from `end.result` | 8 |
| Step `{operation, arguments}` | Transport-free step in `meta.next` | `<tool> [<collection>] <verb> [<ID>] [control flags…] [--input=<JSON>] --json` | ATIP-0034 4 |
| Discovery and guides | `schema`, `skills.list`, `skills.get` | `<tool> schema … --json`, `<tool> skills list [--json]`, `<tool> skills get <ID> [--full] [--json]`, plus first line of root `--help` | ATIP-0035 |

## 2. Command words, argv grammar and argument `cli` metadata

### 2.1. Command path and option derivation

Moved to `ATIP-0033` 1.

### 2.2. Argv syntax

Moved to `ATIP-0033` 2.

### 2.3. Argument `cli` metadata and comma lists

Moved to `ATIP-0033` 3.

## 3. Output selection, reserved flags and text mode

### 3.1. Output selection (`--json`) and text mode

Moved to `ATIP-0010` 1.

### 3.2. Artifacts (`kind: "artifact"`)

Moved to `ATIP-0036` 1.

### 3.3. Reserved CLI flags and operands

Moved to `ATIP-0033` 4.

## 4. Output channels and interactive limits

Moved to `ATIP-0010` 2.

## 5. Help, version, `schema`, `skills list` and `skills get`

### 5.1. `--help` and `--version`

Moved to `ATIP-0035` 1.

### 5.2. Invoking `schema` on the CLI

Moved to `ATIP-0035` 2.

### 5.3. Invoking `skills list` and `skills get` on the CLI

Moved to `ATIP-0035` 3.

## 6. Outcome and exit status

6.1. Moved to `ATIP-0011` 1.1.

6.2. **Accepted work on the CLI (Table T7).** Starting an `async` operation exits `0` with `meta.work: {id, state:
"working", createdAt, updatedAt}`. Running the monitor operation without `--wait` exits `0` in every state (`working`,
`done`, `failed`, `cancelled`). Running the monitor with `--wait` (and optional `--timeout <DURATION>`) exits `0` when
`state` reaches `"done"`, exits `1` with the tool's `<SUBJECT>_FAILED` or `<SUBJECT>_INCOMPLETE` code (`refused: false`)
when `state` is `"failed"` or `"cancelled"`, exits `1` with the tool's `<SUBJECT>_TIMEOUT` code (`refused: false`,
`retryable: true`) when the wait times out while still `"working"`, and exits `2` with `<SUBJECT>_NOT_FOUND` (`refused:
true`) when the work id is unknown.

6.3. Moved to `ATIP-0011` 1.2.

6.4. **Framing failures (Table T10).**

| Situation | CLI behaviour in JSON mode |
|---|---|
| Malformed argv syntax (unclosed option, unexpected operand, unknown flag, `--input` twice or without value) | Exit `2`, failure envelope with `INPUT_INVALID` (or finer replacement), reason `SYNTAX` or `UNKNOWN_ARGUMENT` |
| `--input` payload exceeds `input.maxBytes`, batch exceeds `input.maxItems`, or query exceeds `query.limits` | Exit `2`, failure envelope with `INPUT_TOO_LARGE` (`TOO_MANY_BYTES`, `TOO_MANY_ITEMS`, or `TOO_COMPLEX`) |
| `--input` file unreadable, stdin is a TTY with `--input -`, empty source, invalid JSON, non-object JSON, or control argument in document | Exit `2`, failure envelope with `INPUT_INVALID` and corresponding reason (`UNREADABLE`, `STDIN_TTY`, `EMPTY`, `NOT_JSON`, `NOT_OBJECT`, `BATCH_UNSUPPORTED`, `CONTROL_IN_DOCUMENT`) |
| Argument value fails `Input` schema, `required`, `domain`, dot-segment / R2 rule on `id` or `parent`, query rules, `constraints` or `validators` | Exit `2`, failure envelope with `INPUT_INVALID` (or declared code) and JSON Pointer in `error.field` |
| Runtime cannot start before tool code runs | Non-zero exit status, stdout empty |

## 7. `--input`, step rendering and batches

Shape: `schema/batch-report.schema.json`.

### 7.1. `--input` availability and sources

Moved to `ATIP-0034` 1.

### 7.2. `--input` document shape

7.2.1. Moved to `ATIP-0034` 2.1.

7.2.2. The document of one invocation is in `ATIP-0034` 2.1. A JSON array of objects, or a file or stdin containing more than one whitespace-separated JSON object (NDJSON),
is a **batch** (7.5). Passing an array or NDJSON to an operation that does not declare `input.batch: true` is refused
with `INPUT_INVALID`, reason `BATCH_UNSUPPORTED`, `field` `""`.

### 7.3. Control arguments and merging `--input` with argv

Moved to `ATIP-0034` 3.

### 7.4. Rendering a step `{operation, arguments}` to CLI argv

Moved to `ATIP-0034` 4.

### 7.5. Batches

7.5.1. An operation that is not `destructive` MAY accept batch input on the CLI by declaring `input: {maxBytes, batch:
true, maxItems}` and an output with `batch: true` in its CLI operation document (ATIP-0022 5.3). A batch is
submitted via `--input` as a JSON array of at least one input document or as NDJSON (7.2.2). A batch with more than
`input.maxItems` items is refused before execution with `INPUT_TOO_LARGE`, reason `TOO_MANY_ITEMS`, `field` `""`.

7.5.2. **Preflight and execution.** Preflight runs ATIP-0034 3.2 steps 1–5 on every item in the batch before any item executes.
Execution then runs items sequentially in index order (`0`, `1`, …) and stops at the first item that fails:

| Outcome | Exit | `ok` | `error.code` | `data` |
|---|---|---|---|---|
| Any item fails preflight (steps 1–5) | `2` | `false` | The first failing item's code, `refused: true`, `field` `"/<index>/…"` | Omitted |
| Every item succeeds | `0` | `true` | — | Batch report (`schema/batch-report.schema.json`), every item `status: "written"` or `"unchanged"` with `data` |
| Item `<index>` fails during step 6 | `1` | `false` | `BATCH_INCOMPLETE`, `refused: false`, `field` `"/<index>"` | Partial batch report: items `< <index>` `"written"` or `"unchanged"` with `data`; item `<index>` `"failed"` with `error`; items `> <index>` `"skipped"` |

7.5.3. A batch is not an atomic transaction: items before a failed item retain their effects, and the failed item's own
`error.refused` states whether that item refused before making effects (`true`) or failed during execution (`false`).

## 8. Streams

8.1. **NDJSON framing (Table T8).** When an operation with a `stream` output runs with `--json`, stdout carries Newline
Delimited JSON (NDJSON): one compact UTF-8 JSON line terminated by LF (`\n`) for the `start` item, one line for each
`event` item, and one line for the `end` item (`schema/stream-line.schema.json`, `spec/core.md` 10.1).

8.2. **Exit status and pre-stream refusal.** The process exit status is the exit status of the `end` item's `result`
envelope (`0` when `result.ok` is `true`, `1` when `result.ok` is `false`). If the operation refuses before the stream
begins (`error.refused: true`), it prints a single failure envelope line on stdout (no `start` line) and exits `2`.
Text-mode stream output (without `--json`) is outside the protocol.

## 9. CLI design and catalog rules

Moved to `ATIP-0033` 5, but for the half on batches of the rule on batches and artifacts, which stays here until its own specification takes it.

### 9.1. Command-line design rules

Moved to `ATIP-0033` 5.1.

### 9.2. CLI catalog self-description rules

Moved to `ATIP-0033` 5.2, but for the half of rule 5 on batches; the half on artifacts moved to `ATIP-0036` 2.

5. **Batches.** An operation has an output with `batch: true` if and only if `input.batch` is `true`, and `input.maxItems` is present if and only if `input.batch` is `true`; a `destructive` operation never has `input.batch: true`.

## 10. Conformance and checker verification

10.1. Moved to `ATIP-0009` 2.1.

10.2. **What the checker verifies on the CLI** (informative; see `approaches/checker.md`). When invoked with
`atip check --bin <BINARY> --binding cli`, the checker exercises the core checks (`spec/core.md` 3.6) by rendering
steps through ATIP-0034 4 and additionally verifies:

- the argv grammar of ATIP-0033 2 (joined and separate long options, `--` operand terminator, short options, repeatable options
  and `cli.commaList`);
- JSON mode detection before `--` despite argv parse errors (ATIP-0010 1.4), and independence from terminal or environment
  variables (ATIP-0010 1.3);
- exactly one compact JSON document and a trailing newline on stdout (ATIP-0010 2.1), no result or error on stderr (ATIP-0010 2.2), exit
  statuses 0, 1 and 2 matching `ok` and `error.refused` (ATIP-0011 1.1), and no interactive prompt when stdin/stdout is a terminal
  (ATIP-0010 2.4);
- root `--help` first-line pointers to `<tool> schema --json` (L1) and `<tool> skills list` / `<tool> skills get` (L2),
  refusal of `--help --json` and `--version --json` with `INPUT_INVALID` after path resolution (ATIP-0035 1.2), and empty stdout
  on text-mode refusals (ATIP-0010 2.3);
- equivalence of the flag/operand form and the `--input` form on every operation, `INPUT_CONFLICT` when argv and
  `--input` disagree, refusal of control arguments inside `--input` (`CONTROL_IN_DOCUMENT`), and batch preflight and
  execution (`BATCH_INCOMPLETE`) where declared (7).
