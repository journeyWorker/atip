# Rust: clap stays the source, the catalog is generated

Not normative. How a Rust tool built on clap 4, such as canon and lute, speaks `atip/2` with the crate `atip` 0.4 without
a second description of its command tree. Section numbers ("core 8.1", "CLI binding 7.3") refer to `spec/2/`. A tool
still on `atip/1` stays on `atip = "0.3"`; nothing in 0.4 speaks `atip/1`.

## 1. The principle

clap already parses argv, so it is the only description of syntax. Everything clap does not know (effect, idempotency,
error codes, outputs and their schemas, examples, validators, domains, value-conditional constraints) lives in one table
per tool keyed by operation id, and the projection refuses a tree and a table that do not name the same operations. The
`schema` answers, the derived OpenAPI document and the guide's operation reference are rendered from those two sources.
The same operation is then served on the CLI, over HTTP and over MCP from one catalog.

## 2. The crate

```toml
[dependencies]
atip = "0.4"

[dev-dependencies]
atip = { version = "0.4", features = ["validate"] }
```

The feature `validate` links `jsonschema`; a tool that only builds documents and refuses arguments leaves it off, and its
tests turn it on. The modules:

```text
atip
├── id         operation ids ↔ CLI words, HTTP routes; argument names ↔ CLI flags; clap_argument_name
├── condition  the fifteen conditions, the twelve core codes, a code's condition and refused, CodeInfo::{of, core}
├── outcome    Outcome (exit, isError), http_status, HttpFraming (T10), the OpenAPI status texts
├── error      Error (refused, JSON Pointer field, Hint), CodeInfo, ReasonInfo, WarningInfo, redact
├── step       Step {operation, arguments}; to_argv, to_http, to_mcp (Table T9)
├── envelope   Envelope, Meta (operation, work, next, page, fields, …), StreamLine, line, print_line
├── doc        the typed catalog documents a tool builds (tree, group, operation, argument and cli, schemas)
├── catalog    Catalog: full argument set, derive_input, project(binding), schema_answer, openapi
├── project    Table + Table::project(&clap::Command) → Projection; schema and skills show commands
├── constraint the relations clap reports, as constraints
├── input      read: --input framing, argv document, merge, env/default fill, Input and constraint validation
├── help       command words over the clap tree; --help/--version with --json refused
├── argv       JSON mode
├── cursor     cursors bound to the operation and its arguments; the next-page step
├── plan       Plan, its digest (JCS, sha256:), preview, commit and preview steps, the gate, the stop part-way
├── fields     field paths, projection, meta.fields, the declaration checks (Annex F)
├── domain     the domain profile and patterns (Annex V); admits without a validator
├── mcp        the tools read, write, destructive; tools/list, instructions, resolve, WRONG_TOOL
├── schema     schema/2 embedded; with `validate`: problems, def_problems, compile
└── check      with `validate`: the rules of scripts/check-2.ts over catalogs, envelopes, streams, exchanges
```

### 2.1 Errors and codes

A tool keeps one sorted table of `CodeInfo` rows. A row of its own code is built from the code and its condition, so
`refused` and `retryable` cannot disagree with the name (core 6.2.3); a core code takes `CodeInfo::core`:

```rust
use atip::{CodeInfo, Condition, Error, Hint};

pub const CODES: &[CodeInfo] = &[
    CodeInfo::core("INPUT_INVALID", "The input document breaks the operation's Input.", "Fix the argument `field` names.", &[]),
    CodeInfo::of("MEMBER_NOT_FOUND", Condition::NotFound, "No member has that number.", "List the members.", &[]),
    CodeInfo::of_retryable("SYNC_INCOMPLETE", Condition::Incomplete, true, "The sync stopped part-way.", "Repeat it.", &[]),
    // …
];

let error = Error::new(atip::find_code(CODES, "MEMBER_NOT_FOUND").expect("registered"), "no member 41")
    .argument("number")                     // field: "/number"
    .received(41)
    .hint(Hint::operation("member_list", arguments).with_text("list the members"));
```

`CodeInfo::of` does not build a code that is not `<SUBJECT>_<CONDITION>` with the condition given, or that takes a core
code's name: in a `const` table that is a compile error. A reason is registered under its code and set with
`.reason("NOT_JSON")`; a test asserts every call site names a registered reason (`CodeInfo::find_reason`). The table
serializes as the `errors` answer (`doc::errors_doc`), the warning table as `warnings` (`doc::warnings_doc`).

`refused` travels inside the error on every binding; each binding maps the outcome itself:
`Envelope::exit()` (CLI 0, 1, 2), `Envelope::http_status(accepted)` (Table T3), `Envelope::is_error()` (MCP). A stop
part-way is the tool's `<SUBJECT>_INCOMPLETE` with the refused code as `reason` (`plan::stopped_part_way`); the reasons of
such a row are `refusal_reasons(rows)` (core 6.3.2).

### 2.2 Envelopes and steps

```rust
use atip::{Envelope, Meta, Step, WorkState};

let meta = Meta::new("acme", env!("CARGO_PKG_VERSION"), "1.0")
    .operation("deploy_start")
    .work(&id, WorkState::Working)
    .next(Step::new("deploy_status", Map::new()).with("deployment", id.clone()).with("wait", true));
atip::print_line(&atip::line(&Envelope::success(report, meta)));
```

A step never holds a command line (core 11.3). A caller, and a tool that prints steps in text mode, renders one with the
binding's rule: `step.to_argv()` (the words, the control flags in their order, `--input=<JSON>`, `--json`),
`step.to_http(base)`, `step.to_mcp(effect)` (the tool of the operation's effect, `{operation, arguments}`). `serde_json`
is built without `preserve_order`, so `--input` holds its members in key order; an object's member order carries no
meaning, and a comparison of two renderings reads the `--input` word as JSON.

## 3. Projecting clap

```rust
use atip::project::{point_help_at_schema, schema_command, skills_command};
use atip::doc::{Idempotency, Level};
use atip::{ArgRow, Op, Table};

let root = cli::command()
    .subcommand(schema_command())
    .subcommand(skills_command());
let table = Table::new("acme", env!("CARGO_PKG_VERSION"), Level::L2)
    .errors(CODES.iter().copied())
    .schema_example("member_list")
    .guides("SKILL_NOT_FOUND", "deploy")
    .op("member_show", Op::read().report("MemberReport").schemas(member_schemas()).example(json!({"number": 7})))
    .op("member_tag", Op::write(Idempotency::ReplaySafe)
        .argument("tag", ArgRow::new().domain(json!({"pattern": "^[a-z][a-z0-9-]*$"})))
        .report("TagReport")
        .errors(["MEMBER_NOT_FOUND"])
        .example(json!({"number": 7, "tag": "core"})));
let projection = table.project(&root)?;     // Err(Problem) names the operation and argument at fault
let root = point_help_at_schema(root, "acme", Level::L2);
```

`Projection` holds the typed documents (`tree`, `groups`, `operations`, `schemas`) and the `Catalog` built from them:
`catalog.schema_answer(&arguments)` is every `schema` answer, `catalog.project(Binding::Http, false).openapi()` the
document of `GET {base}/openapi.json`. The crate supplies `schema` and `skills show` with their documents, so a tool
writes no row for them. A tool test compares its checked-in catalog with the projection, as canon's `cli_spec.rs` does.

### 3.1 valueType

| clap | `valueType` |
|---|---|
| `ArgAction::SetTrue` | `boolean` |
| `ArgAction::Count` | `integer` with `cli.count` and `domain {minimum: 0}` |
| non-empty `get_possible_values()` | `enum` |
| value parser of `i8`…`i64`, `u8`…`u64`, `isize`, `usize` | `integer`, with the type's bounds as its domain where they are inside ±(2^53−1) |
| … of `f32`, `f64` | `number` |
| … of `PathBuf` | `path` |
| … of `String`, `OsString` | `string` |
| a parser of the tool's own | `ArgRow::value_type` (a JSON value → `json`); without one, `Problem::UnknownParser` |

Refused as `Problem::Unsupported`: `SetFalse` (a boolean is `true` when its flag is given), aliases (an argument has one
name, Annex S1 item 5), hidden arguments, a value delimiter other than `,`, an option of more than one word. `repeatable`
is `ArgAction::Append` or a variadic operand; `required` is `is_required_set()`; `cli.commaList` is
`value_delimiter(',')`; positionals take `cli.position` in order. A default is parsed with the argument's type and
refused when it does not parse; a default computed at run time is no clap default but `ArgRow::default_note`. The name is
`id::clap_argument_name`: the long option back to camelCase, else the camelCase of the id, which is also what
`input::read` reads argv with.

### 3.2 Constraints and domains

`conflicts_with` becomes `atMostOne`, a required `ArgGroup` `exactlyOne` or `atLeastOne`; `Arg::requires`,
`required_if_eq` and the rest have no public getter, so the table states them (`Op::constraint(Constraint::requires(…))`).
A domain (Annex V) comes from the table: clap's ranged parsers keep their bounds private. `domain::profile_problems`
checks it, including the restricted I-Regexp form of a `pattern` and its compilation by the `regex` crate, and
`domain::admits` judges a value without a JSON Schema validator. Checks outside the profile are validators with their
`rejects` (core 12.5.3).

### 3.3 Output schemas

Reports derive `schemars::JsonSchema`, and `project::add_schema` lifts a generated schema into the operation's
`schemas` (its `$defs` to sibling names, `$ref`s to `#/schemas/<Name>`, no `$id`). schemars describes a type either as it
is serialized or as it is deserialized; an output schema describes what the tool prints, so a report uses the serialize
view (`SchemaSettings::draft2020_12().for_serialize()`) and every `Option` field carries
`#[serde(skip_serializing_if = "Option::is_none")]`; the deserialize view is for a pass-through record only. A record
schema of an output with `fields` must be projectable (Annex F5): `Option<T>` becomes
`anyOf: [{$ref}, {type: null}]`, which is allowed.

## 4. A request on the CLI

`input::read(&spec, &leaf, &matches, &Process)` is the whole of CLI binding 7.3.2 steps 1–5 for one operation: it frames
`--input` (inline, a file or `-`, the size bound before parsing, a batch), reads the values the command line gave from
`ArgMatches` (`ValueSource::CommandLine` only), merges the two (`INPUT_CONFLICT` at `/<name>`), fills `cli.env` then
`default`, and validates against the operation's `Input` and constraints, with the pointers of the input document. It
returns `Received::One(request)` or `Received::Batch(items)`; `request.given` is what the constraints were judged on and
`request.carried()` what a step repeats. clap parses first, so a requirement clap enforced would refuse a complete
`--input` with an empty argv: declare `required` in the table (`ArgRow::required(true)`) and the relations as
constraints, and leave the clap argument optional; `input::read` checks both after the merge.

The command words resolve with `help::resolve` and `help::require_operation` (`OPERATION_NOT_FOUND` with the ids at that
position, `OPERATION_REQUIRED` with a group's children); `--help` and `--version` with `--json` are refused after the words
resolve (`help::json_request`, `refuse_help`, `refuse_version`). `argv::wants_json` is JSON mode: `--json` anywhere before
the first `--`, even when argv does not parse.

Paging: `cursor::issue` binds a cursor to the operation and every non-control argument, `cursor::resume` refuses another
one with `CURSOR_INVALID` at `/cursor`, `cursor::next_page` is the step with the same arguments and `cursor`. A
destructive operation previews with `Plan::preview` and leads `meta.next` with `plan::commit_step`; `plan::gate` commits
exactly the previewed plan or refuses with `PLAN_STALE` and the preview step. `fields::Declared` selects and projects
the `fields` argument and writes `meta.fields`.

## 5. HTTP and MCP

The same catalog serves the other bindings through `Catalog::project`: on HTTP no operation with a `path` argument, no
`cli` member, no batch; over MCP on stdio the `path` operations stay. An HTTP adapter routes `POST {base}/<words>` with
`id::of_route`, answers the framing failures of Table T10 with `HttpFraming`, validates the body with `input::validate`
and `input::check_constraints`, and sets the status from `Envelope::http_status`. An MCP server lists `mcp::tools_list()`,
puts `mcp::instructions_line` first in its `instructions`, and resolves every `tools/call` with `mcp::resolve`
(`Refusal::UnknownTool` is a JSON-RPC error `-32602`, `Refusal::Refused` a result with `isError: true`).

## 6. Tests a tool writes

- The projection succeeds (`Table::project` returns no `Problem`) and equals the checked-in catalog.
- With `validate`: every envelope the tool's tests produce passes `check::envelope_problems` against the catalog, every
  stream `check::stream_problems`, and the catalog `check::catalog_problems` (Annex S2, the registries).
- Every `examples` document and every `rejects` document runs through the real parser and handler: the examples
  succeed, each `rejects` document is refused with its validator's code and nothing else fails first.
- The flag form and the `--input` form of every example give the same document; one value changed against argv gives
  `INPUT_CONFLICT`.
- Refusals and previews change nothing (core 7.2), telemetry and logs included.

## 7. Signals and staging

A Rust binary killed by a signal needs no envelope. Restore the default `SIGPIPE` at startup (Rust ignores it), and
release what the tool claimed from a flag the handler sets. A launcher that spawns the binary re-raises the child's
signal or exits 128+n.

A write operation has two codes for a failure that can happen before or during its work (`STORE_UNAVAILABLE`, refused;
`STORE_FAILED`, ran). Where the handler can mark the start of its work cheaply, a failure before the mark takes the
refusal and one after it the `_FAILED` code; where it cannot, every failure after the arguments and objects resolved is
the `_FAILED` code (core 6.3.1). The reverse, a refusal after something changed, is never done.

## 8. canon and lute

canon (`crates/canon-cli/src/`) moves its `spec.rs` table to `project::Table`, its `cli_error.rs` to `atip::Error` and
`CodeInfo::of`, `json_out.rs` to `Envelope` and `Meta` (`meta.command` → `meta.operation`, `next` argv → steps),
`safety.rs` to `plan`, and `input.rs` to `input::read`; `USAGE`, `UNKNOWN_COMMAND`, `COMMAND_REQUIRED` and
`OPERATION_REUSED` become `INPUT_INVALID`, `OPERATION_NOT_FOUND`, `OPERATION_REQUIRED` and `IDEMPOTENCY_KEY_CONFLICT`,
and `--operation` becomes `--idempotency-key`. lute (0.53.1, which never spoke `atip/1`) adopts `atip/2` directly: its flat
envelope nests under `data` and `meta`, its `E-CLI-*` codes become core codes and `<SUBJECT>_<CONDITION>` codes, its
`schema` adopts the projection, and `compile --stream` and `play --events` become stream outputs.
