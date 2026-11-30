//! `atip schema`: the self-description of `atip` itself (core 12), projected from its clap tree ([`crate::cli::command`])
//! and the table below by `atip::project`, and the input processing each of its operations runs (core 4.4).
//!
//! The table holds what clap cannot say: the effect and note of `check`, its codes, its output (the report's JSON Schema,
//! written by schemars), its example, which arguments are required, and the bounds of `jobs`. The crate adds `schema` and
//! `skills_show` with their documents. `docs/atip.cli.json` holds every `schema` answer as `atip` gives it; a test keeps
//! it equal (`tests/cli_spec.rs`).

use std::sync::LazyLock;

use serde_json::{json, Map, Value};

use atip::doc::{Argument, ArgumentItem, Constraint, InputDoc, Level, OperationDoc};
use atip::project::add_schema;
use atip::{ArgRow, Catalog, Error, Op, Projection, Table};

use crate::output::{ERRORS, TOOL, VERSION, WARNINGS};
use crate::report::Report;

/// The level `atip` claims on the CLI.
pub const LEVEL: Level = Level::L2;

/// The `effectNote` of `check`.
pub const CHECK_NOTE: &str = "Runs the binary under test (on HTTP as a server, stopped with its process group), and the fixture's prepare programs and setup requests, in scratch copies of the fixture state under TMPDIR, and removes the copies before it ends; it writes nothing else.";

/// The largest `jobs`: the largest integer the contract carries (Annex V3).
pub const MAX_JOBS: u64 = 9_007_199_254_740_991;

fn table() -> Table {
    let mut report = Map::new();
    add_schema(
        &mut report,
        "Report",
        serde_json::to_value(schemars::schema_for!(Report)).expect("a schema serializes"),
    )
    .expect("the report's schema lifts into a schemas answer");
    let check = Op::read()
        .note(CHECK_NOTE)
        .errors([
            "BINARY_INVALID",
            "FIXTURE_INVALID",
            "LEVEL_FAILED",
            "SCRATCH_FAILED",
            "SCRATCH_UNAVAILABLE",
        ])
        .report("Report")
        .schemas(report)
        .argument("bin", ArgRow::new().required(true))
        .argument("fixture", ArgRow::new().required(true))
        .argument(
            "level",
            ArgRow::new().default_note(
                "the level the tool's own schema tree declares, and L0 when it answers none",
            ),
        )
        .argument(
            "jobs",
            ArgRow::new()
                .domain(json!({"minimum": 1, "maximum": MAX_JOBS}))
                .default_note("half the processors atip may use, at most 4 and at least 1"),
        )
        // Examples of a read operation are run by a deep check of `atip` itself: none of them asks for `deep`, which would
        // run the examples again.
        .example(json!({"bin": "atip", "fixture": "atip.fixture.json", "level": "L0"}))
        .example(json!({"bin": "atip", "fixture": "atip.fixture.json", "level": "L1", "jobs": 1}));
    Table::new(TOOL, VERSION, LEVEL)
        .errors(ERRORS)
        .warnings(WARNINGS)
        .schema_example("check")
        .guides("GUIDE_NOT_FOUND", crate::guides::DEFAULT)
        .op("check", check)
}

/// What the request processing needs of one operation: its full argument set, constraints and input bound.
#[derive(Debug, Clone)]
pub struct OperationSpec {
    pub arguments: Vec<Argument>,
    pub constraints: Vec<Constraint>,
    pub input: InputDoc,
}

/// `atip`'s catalog and the request processing of each operation, built once.
#[derive(Debug)]
pub struct Described {
    pub projection: Projection,
    operations: Vec<(String, OperationSpec)>,
}

impl Described {
    /// The processing of `operation`, a request of which resolved over the clap tree.
    pub fn spec(&self, operation: &str) -> Option<atip::input::Spec<'_>> {
        self.operations
            .iter()
            .find(|(id, _)| id == operation)
            .map(|(id, spec)| atip::input::Spec {
                operation: id,
                arguments: &spec.arguments,
                constraints: &spec.constraints,
                input: spec.input,
                errors: &ERRORS,
            })
    }

    /// The catalog every `schema` answer is read from.
    pub fn catalog(&self) -> &Catalog {
        &self.projection.catalog
    }
}

/// The full argument set of `doc` (core 12.5.1): its own arguments, the shared ones of the tree and the reserved ones it
/// names, and `fields` when an output declares it.
fn full_set(doc: &OperationDoc, shared: &[Argument]) -> Vec<Argument> {
    let mut out: Vec<Argument> = doc
        .arguments
        .iter()
        .filter_map(|item| match item {
            ArgumentItem::Defined(argument) => Some((**argument).clone()),
            ArgumentItem::Named(name) => shared
                .iter()
                .find(|argument| argument.name == *name)
                .cloned()
                .or_else(|| atip::input::reserved(name)),
        })
        .collect();
    let fields = doc.outputs.iter().any(|output| {
        matches!(
            output,
            atip::doc::Output::Report {
                fields: Some(_),
                ..
            }
        )
    });
    if fields && !out.iter().any(|argument| argument.name == "fields") {
        out.extend(atip::input::reserved("fields"));
    }
    out
}

/// The described `atip`: the projection of [`crate::cli::command`] and the table.
///
/// # Panics
/// When the tree and the table do not project: a bug of this build, which `tests/cli_spec.rs` catches.
pub fn described() -> &'static Described {
    static DESCRIBED: LazyLock<Described> = LazyLock::new(|| {
        let projection = table()
            .project(&crate::cli::command())
            .unwrap_or_else(|problem| panic!("atip's tree does not project: {problem}"));
        let operations = projection
            .operations
            .iter()
            .map(|doc| {
                (
                    doc.operation.clone(),
                    OperationSpec {
                        arguments: full_set(doc, &projection.tree.arguments),
                        constraints: doc.constraints.clone(),
                        input: doc.input,
                    },
                )
            })
            .collect();
        Described {
            projection,
            operations,
        }
    });
    &DESCRIBED
}

/// The answer of `schema` for the validated `arguments` (core 12.1): the `data` of the answer, or its refusal.
///
/// # Errors
/// `OPERATION_NOT_FOUND` for an id the catalog lacks (`field` `/operation`), `INPUT_INVALID` for an unknown error or
/// warning code (`/error`, `/warning`) and for `schemas` of a group (`/schemas`).
pub fn answer(arguments: &Map<String, Value>) -> Result<Value, Error> {
    let catalog = described().catalog();
    if let Some(task) = arguments.get("search").and_then(Value::as_str) {
        return Ok(search(catalog, task));
    }
    catalog.schema_answer(arguments).map_err(|code| {
        let ids: Vec<String> = catalog
            .entries()
            .iter()
            .filter_map(|entry| entry["operation"].as_str().map(str::to_string))
            .collect();
        if code == "OPERATION_NOT_FOUND" {
            return Error::core(
                "OPERATION_NOT_FOUND",
                format!(
                    "{} is no operation or group of atip",
                    arguments["operation"]
                ),
            )
            .field("/operation")
            .expected(ids);
        }
        let (field, expected, what): (&str, Vec<String>, &str) = if arguments.contains_key("error")
        {
            (
                "/error",
                codes(&catalog.errors),
                "no code of the error registry",
            )
        } else if arguments.contains_key("warning") {
            (
                "/warning",
                codes(&catalog.warnings),
                "no code of the warning registry",
            )
        } else {
            (
                "/schemas",
                Vec::new(),
                "a group has no schemas: name an operation",
            )
        };
        let named = arguments
            .get(&field[1..])
            .map_or_else(String::new, Value::to_string);
        let mut error = Error::core("INPUT_INVALID", format!("{named} is {what}"))
            .reason("INVALID_VALUE")
            .field(field);
        if !expected.is_empty() {
            error = error.expected(expected);
        }
        if field == "/error"
            && catalog
                .warnings
                .iter()
                .any(|entry| entry["code"] == arguments["error"])
        {
            let mut step = Map::new();
            step.insert("warning".to_string(), arguments["error"].clone());
            error = error.hint(
                atip::Hint::operation("schema", step)
                    .with_text("the code is a warning: read it from the warning registry"),
            );
        }
        error
    })
}

fn codes(entries: &[Value]) -> Vec<String> {
    entries
        .iter()
        .filter_map(|entry| entry["code"].as_str().map(str::to_string))
        .collect()
}

/// `schema` with `search` (core 12.7.1): the tree with `query`, its operations ranked by how many words of the task their
/// id and summary share, best first; those that share none are left out.
fn search(catalog: &Catalog, task: &str) -> Value {
    let words: Vec<String> = task
        .split(|c: char| !c.is_alphanumeric())
        .filter(|word| !word.is_empty())
        .map(str::to_lowercase)
        .collect();
    let mut ranked: Vec<(usize, usize, Value)> = catalog
        .entries()
        .iter()
        .enumerate()
        .filter(|(_, entry)| entry.get("kind").is_none())
        .filter_map(|(at, entry)| {
            let text = format!(
                "{} {}",
                entry["operation"]
                    .as_str()
                    .unwrap_or_default()
                    .replace('_', " "),
                entry["summary"].as_str().unwrap_or_default()
            )
            .to_lowercase();
            let hits = words
                .iter()
                .filter(|word| text.contains(word.as_str()))
                .count();
            (hits > 0).then(|| (hits, at, entry.clone()))
        })
        .collect();
    ranked.sort_by(|a, b| b.0.cmp(&a.0).then(a.1.cmp(&b.1)));
    let mut tree = catalog.tree.clone();
    tree["query"] = Value::String(task.to_string());
    tree["operations"] = Value::Array(ranked.into_iter().map(|(_, _, entry)| entry).collect());
    tree
}

#[cfg(test)]
mod tests {
    use serde_json::{json, Map, Value};

    use super::{answer, described};

    fn arguments(value: Value) -> Map<String, Value> {
        value.as_object().cloned().expect("an object")
    }

    #[test]
    fn atip_describes_itself_with_no_problem_of_the_catalog_rules() {
        let catalog = described().catalog();
        assert_eq!(atip::check::catalog_problems(catalog), Vec::<String>::new());
        assert_eq!(catalog.level(), "L2");
        assert_eq!(catalog.operation_ids(), ["check", "schema", "skills_show"]);
        for id in catalog.operation_ids() {
            assert!(described().spec(id).is_some(), "{id}");
        }
    }

    #[test]
    fn schema_refuses_what_names_nothing_with_the_pointer_of_the_argument() {
        for (given, code, field) in [
            (
                json!({"operation": "nosuch"}),
                "OPERATION_NOT_FOUND",
                "/operation",
            ),
            (
                json!({"operation": "skills", "schemas": true}),
                "INPUT_INVALID",
                "/schemas",
            ),
            (json!({"error": "NOSUCH_XYZ"}), "INPUT_INVALID", "/error"),
            (json!({"error": "SHOULD_FAILED"}), "INPUT_INVALID", "/error"),
            (
                json!({"warning": "NOSUCH_XYZ"}),
                "INPUT_INVALID",
                "/warning",
            ),
        ] {
            let error = answer(&arguments(given.clone())).expect_err("a refusal");
            assert_eq!(
                (error.code(), error.field_pointer()),
                (code, Some(field)),
                "{given}"
            );
        }
        let found = answer(&arguments(json!({"search": "check a binary"}))).expect("a tree");
        assert_eq!(found["query"], "check a binary");
        assert_eq!(found["operations"][0]["operation"], "check");
    }
}
