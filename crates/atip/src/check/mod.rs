//! The rules of `atip/2` that JSON Schema cannot state, over documents as `serde_json::Value` (feature `validate`): what a
//! checker of a real tool needs, and what `scripts/check-2.ts` applies to `examples/2/`.
//!
//! The documents are read as JSON, not through a typed model: a typed model would lose an invalid member (a `kind` at its
//! default) that a checker must refuse. Every function returns one line per problem, empty when the document is right,
//! and the first line is the one to show; where the contract's schema rejects a document, the line says which branch of
//! the schema (`envelope`, `stream-line`, `catalog` by `ok`, `type`, `data.kind`).
//!
//! - [`catalog_problems`]: Annex S2 and the rules of each binding's catalog (core 12.2), the domains (Annex V), the
//!   `fields` of an output (Annex F), the `schemas` answers and the registries (core 6).
//! - [`input_problems`], [`cli_input_problems`]: an input document against the `Input` its arguments derive and the
//!   relations of the operation (core 4); the framing documents of the CLI's `--input` (CLI binding 4.3).
//! - [`envelope_problems`], [`stream_problems`]: one envelope or stream in the context of the catalog and the request it
//!   answers (core 5 to 11); [`contract_problem`] and [`schema_answer_problems`] are the parts they share.
//! - [`parse_argv`]: the input document a CLI argv gives (CLI binding 4).
//! - [`exchange_problems`]: a recorded session of the CLI, HTTP or MCP binding against its tables (T1 to T11), with the rendering of a step
//!   (T9) and a [`Reference`] of the core documents.
//!
//! A catalog that is built from the `data` of the `schema` answers ([`crate::Catalog`]); the HTTP and MCP catalogs derive
//! from the CLI one ([`crate::Catalog::project`]).

mod argv;
mod catalog_rules;
mod envelope_rules;
mod exchange;
mod input;
mod json;
mod stream;
mod validator;

use serde_json::{Map, Value};

pub use argv::{parse_argv, ParsedArgv};
pub use catalog_rules::catalog_problems;
pub use envelope_rules::{contract_problem, envelope_problems};
pub use exchange::{exchange_problems, schema_answer_problems, Reference};
pub use input::{cli_input_problems, input_problems};
pub use stream::stream_problems;

/// The request an answer is judged against: the operation it named and the input document the tool received (a CLI
/// batch: the documents of `--input`). With it a `field` pointer must resolve in the document, a preview's commit step
/// repeats its arguments and a next-page step is the arguments plus `cursor`; without it only what the answer says is
/// judged.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Request {
    /// The operation the request resolved to, when it did.
    pub operation: Option<String>,
    /// The operation or group id the caller wrote, resolved or not (`""` for none): the position `expected` of
    /// `OPERATION_NOT_FOUND` and `OPERATION_REQUIRED` is judged at. Without it `expected` is not judged.
    pub attempted: Option<String>,
    /// The input document.
    pub arguments: Map<String, Value>,
    /// The documents of a CLI batch.
    pub batch: Option<Vec<Value>>,
}

impl From<ParsedArgv> for Request {
    fn from(parsed: ParsedArgv) -> Request {
        Request {
            operation: parsed.operation,
            attempted: Some(parsed.attempted),
            arguments: parsed.arguments,
            batch: parsed.batch,
        }
    }
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::path::Path;

    use serde_json::{json, Value};

    use super::{catalog_problems, parse_argv};
    use crate::Catalog;

    /// The reference catalog of `acme`, from the valid `schema-*` answers of `examples/2/core`.
    fn acme() -> Catalog {
        let core = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../examples/2/core");
        let mut names: Vec<_> = fs::read_dir(&core)
            .expect("examples/2/core exists")
            .filter_map(Result::ok)
            .map(|entry| entry.file_name().to_string_lossy().into_owned())
            .filter(|name| {
                name.starts_with("schema-")
                    && name
                        .split('-')
                        .nth(2)
                        .is_some_and(|rest| rest.starts_with("acme"))
            })
            .collect();
        names.sort();
        let answers: Vec<Value> = names
            .iter()
            .map(|name| {
                serde_json::from_str(&fs::read_to_string(core.join(name)).expect("readable"))
                    .expect("an example is JSON")
            })
            .collect();
        Catalog::from_answers(&answers)
    }

    #[test]
    fn the_reference_catalog_has_no_problem() {
        assert_eq!(catalog_problems(&acme()), Vec::<String>::new());
    }

    #[test]
    fn a_destructive_operation_that_lacks_the_plan_digest_is_refused() {
        let mut catalog = acme();
        let purge = catalog
            .operations
            .get_mut("member_purge")
            .expect("member_purge");
        let arguments = purge["arguments"].as_array_mut().expect("arguments");
        arguments.retain(|argument| *argument != json!("planDigest"));
        let problems = catalog_problems(&catalog);
        assert!(
            problems.iter().any(|problem| problem
                .contains("member_purge: a destructive operation takes commit and planDigest")),
            "{problems:?}"
        );
    }

    #[test]
    fn an_argv_gives_the_input_document_of_its_operation() {
        let catalog = acme();
        let argv: Vec<String> = ["member", "show", "7", "--json"].map(String::from).to_vec();
        let parsed = parse_argv(&catalog, &argv);
        assert_eq!(parsed.operation.as_deref(), Some("member_show"));
        assert_eq!(Value::Object(parsed.arguments), json!({"number": 7}));
        assert!(parsed.problems.is_empty(), "{:?}", parsed.problems);
    }

    #[test]
    fn half_a_commit_may_name_the_half_it_lacks() {
        let catalog = acme();
        let refusal = json!({"ok": false, "error": {"code": "INPUT_INVALID", "message": "half a commit",
            "retryable": false, "refused": true, "reason": "CONSTRAINT", "field": "/planDigest"},
            "meta": {"operation": "member_purge", "contract": "atip/2", "contractVersion": "2.0",
                "schemaVersion": "1.0", "tool": "acme", "toolVersion": "1.0.0"}});
        let request = |arguments: Value| super::Request {
            operation: Some("member_purge".to_string()),
            attempted: Some("member_purge".to_string()),
            arguments: arguments.as_object().cloned().expect("an object"),
            batch: None,
        };
        let half = request(json!({"team": "core", "before": "2020-01-01", "commit": true}));
        let problems = super::envelope_problems(&catalog, &refusal, Some(&half));
        assert!(problems.is_empty(), "{problems:?}");
        let neither = request(json!({"team": "core", "before": "2020-01-01"}));
        let problems = super::envelope_problems(&catalog, &refusal, Some(&neither));
        assert!(
            problems
                .iter()
                .any(|problem| problem.contains("does not resolve")),
            "{problems:?}"
        );
    }
}
