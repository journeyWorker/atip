//! The smallest tool built on `atip`, as a tool that does not validate documents would be: it renders a next step to
//! argv, reads a code's outcome on each binding, and refuses an argument outside its domain. It uses the crate with its
//! default features, so `cargo tree -p atip-probe` is the proof that such a tool does not link `jsonschema`
//! (`tests/dependency_tree.rs`).

use serde_json::{Map, Value};

/// The argv words after the tool name that run `operation` with `arguments` (CLI binding 7.4, Table T9).
pub fn next_argv(operation: &str, arguments: Map<String, Value>) -> Vec<String> {
    atip::Step::new(operation, arguments).to_argv()
}

/// The CLI exit status and the HTTP statuses of a failure with `code`, as the core table fixes its `refused` and HTTP binding Table
/// T3 its statuses (`INPUT_INVALID` is `400` or `422`, by its reason).
pub fn outcome_of(code: &str) -> Option<(u8, Vec<u16>)> {
    let refused = atip::is_refusal(code)?;
    Some((
        atip::Outcome::of(false, refused).exit(),
        atip::outcome::code_statuses(code, false, false),
    ))
}

/// Whether `value` is outside `domain` (Annex V), judged by the crate itself.
pub fn refuses(domain: &Value, value: &Value) -> Result<bool, String> {
    atip::domain::admits(domain, value).map(|admitted| !admitted)
}
