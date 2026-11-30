//! `atip`: what a tool shares to speak the `atip/2` contract (Agent Transport-Independent Protocol), its core and its
//! CLI, HTTP and MCP bindings.
//!
//! The crate lives in the atip repository next to the spec (`spec/2/`) and its schemas (`schema/2/`), and depends on
//! no tool's crate.
//!
//! **Features.** `validate` (off by default) adds the JSON Schema validation of documents and links `jsonschema`. A tool
//! that only builds documents and refuses arguments leaves it off; a checker and every test turn it on.
//!
//! - [`id`]: operation ids and their words, routes and MCP tool names; argument names and their CLI flags.
//! - [`condition`]: the fifteen conditions, the twelve core codes, a code's condition and `refused`, the registration rule
//!   of a registry row, and [`CodeInfo::of`], which builds a tool's own row from its condition.
//! - [`outcome`]: each binding's outcome signal (Table T3): the CLI exit status, the HTTP status, MCP's `isError`; the
//!   HTTP framing failures (Table T10).
//! - [`error`]: the error object [`Error`] with `refused`, a JSON Pointer `field` and a [`Hint`]; the registry rows
//!   [`CodeInfo`], [`ReasonInfo`] and [`WarningInfo`]; [`redact`].
//! - [`step`]: [`Step`] `{operation, arguments}` and its three renderings (Table T9): argv, an HTTP request, a
//!   `tools/call` of the tool of its operation's effect.
//! - [`mcp`]: the MCP binding's three tools `read`, `write` and `destructive`, their fixed `tools/list`, and the
//!   refusal of an operation called through another tool.
//! - [`http`]: the HTTP binding's request frame (the method, media type and query string of Table T10, the route of
//!   Table T1, `input.maxBytes`, the body) and its answer framing, free of any server.
//! - [`envelope`]: [`Envelope`], [`Meta`] with `operation`, `work` and `next`, the stream lines, one compact line.
//! - [`project`]: the catalog of a clap tree: [`Table`] holds what clap does not say, [`Table::project`] builds the
//!   `schema` documents and the [`Catalog`], and the crate supplies the `schema` and `skills show` commands.
//! - [`constraint`]: the relations a clap command reports, as `constraints`.
//! - [`doc`]: the catalog documents a tool builds (tree, group, operation with its arguments and `cli` members,
//!   `schemas`).
//! - [`catalog`]: the catalog as its `schema` answers hold it, and what derives from it: the full argument set and
//!   `Input`, the projection onto each binding, the `schema` answers and OpenAPI 3.1.
//! - [`schema`]: the contract's JSON Schemas (`schema/2/`), embedded, and with `validate` their validators.
//! - [`jcs`]: RFC 8785 canonical JSON, the text a plan digest is the SHA-256 of.
//! - [`argv`]: JSON mode, `--json` anywhere before the first `--` (CLI binding 3.1.4).
//! - [`help`]: the command words over the clap tree (`OPERATION_NOT_FOUND`, `OPERATION_REQUIRED`) and `--help --json`
//!   and `--version --json`, refused (CLI binding 5.1.2).
//! - [`input`]: the CLI processing of a request, framing `--input`, the argv document, the merge, the fill and the
//!   validation against `Input` (CLI binding 7.3.2, core 4.4 steps 1–3), without a JSON Schema validator; and the same
//!   validation of an HTTP or MCP body.
//! - [`domain`]: argument domains and their judge (Annex V).
//! - [`cursor`]: paging cursors bound to the operation and its arguments, and the next-page step (core 8.1).
//! - [`plan`]: the plan of a destructive operation, its digest, the preview and commit steps, the gate and the stop
//!   part-way (core 7.5, 6.3.2).
//! - [`fields`]: field selection and projection, and the checks of a `fields` declaration (core 8.2, Annex F).
//! - `check` (feature `validate`): the rules of the core and the three bindings that JSON Schema cannot state, over
//!   catalogs, envelopes, streams, input documents and recorded exchanges: what `scripts/check-2.ts` checks.

pub mod argv;
pub mod catalog;
#[cfg(feature = "validate")]
pub mod check;
pub mod condition;
pub mod constraint;
pub mod cursor;
pub mod doc;
pub mod domain;
pub mod envelope;
pub mod error;
pub mod fields;
pub mod help;
pub mod http;
pub mod id;
pub mod input;
pub mod jcs;
mod judge;
pub mod mcp;
pub mod outcome;
pub mod plan;
pub mod project;
pub mod schema;
pub mod step;

pub use argv::{argv_wants_json, json_mode, set_json_mode, wants_json};
pub use catalog::{derive_input, Catalog};
pub use condition::{condition_of, is_refusal, registration_problem, Condition, CORE_CODES};
pub use doc::Binding;
pub use envelope::{
    line, print_line, Envelope, Meta, Page, StreamLine, Truncated, Warning, Work, WorkState,
};
pub use error::{
    count_refusals, find_code, find_warning, pointer, redact, refusal_reasons, with_row, CodeInfo,
    Error, Hint, ReasonInfo, WarningInfo,
};
pub use help::{json_request, refuse_help, refuse_version, require_operation};
pub use input::{Host, Process, Received, Spec};
pub use outcome::{http_status, HttpFraming, Outcome, EXIT_FAILED, EXIT_REFUSED, EXIT_SUCCESS};
pub use plan::{Effect, Plan, PlanDigest, Preview};
pub use project::{ArgRow, Op, Problem, Projection, Table};
pub use schema::{CONTRACT, CONTRACT_VERSION};
pub use step::{HttpRequest, Step};
