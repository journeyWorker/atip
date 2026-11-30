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
//! - [`envelope`]: [`Envelope`], [`Meta`] with `operation`, `work` and `next`, the stream lines, one compact line.
//! - [`doc`]: the catalog documents a tool builds (tree, group, operation with its arguments and `cli` members,
//!   `schemas`).
//! - [`catalog`]: the catalog as its `schema` answers hold it, and what derives from it: the full argument set and
//!   `Input`, the projection onto each binding, the `schema` answers and OpenAPI 3.1.
//! - [`schema`]: the contract's JSON Schemas (`schema/2/`), embedded, and with `validate` their validators.
//! - [`jcs`]: RFC 8785 canonical JSON, the text a plan digest is the SHA-256 of.

pub mod catalog;
#[cfg(feature = "validate")]
pub mod check;
pub mod condition;
pub mod doc;
pub mod envelope;
pub mod error;
pub mod id;
pub mod jcs;
pub mod mcp;
pub mod outcome;
pub mod schema;
pub mod step;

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
pub use outcome::{http_status, HttpFraming, Outcome, EXIT_FAILED, EXIT_REFUSED, EXIT_SUCCESS};
pub use schema::{CONTRACT, CONTRACT_VERSION};
pub use step::{HttpRequest, Step};
