//! The contract's own JSON Schemas (`schema/`), embedded at build time with `include_str!` (ATIP-0004 1.1: the schemas are
//! normative for wire shapes).
//!
//! The files the spec publishes are the repository's `schema/`; the crate embeds its copy in `crates/atip/schema/`, so
//! that the published crate carries them. The test `schema_copy` fails when the two differ in any byte or file. With the
//! feature `validate`, [`problems`] and [`def_problems`] check a document against them, and [`compile`] builds a
//! validator for a schema of the tool's own (an output schema, a derived `Input`) whose `$ref`s may name the contract's
//! schemas by `$id`.

#[cfg(feature = "validate")]
use std::collections::HashMap;
#[cfg(feature = "validate")]
use std::sync::{Arc, LazyLock, Mutex};

#[cfg(feature = "validate")]
use jsonschema::{Registry, Resource, Validator};
#[cfg(feature = "validate")]
use serde_json::{json, Value};

/// `meta.contract`: the contract every document follows.
pub const CONTRACT: &str = "atip/2";
/// `meta.contractVersion`: the minor of the contract this crate implements (ATIP-0004 2.4). One build of a tool declares one
/// minor; `atip/2` has one, `2.0`.
pub const CONTRACT_VERSION: &str = "2.0";
/// The base of every `$id` of the contract's schemas.
pub const ID_BASE: &str = "https://atip.chorok.dev/2/";

/// One schema file of `schema/`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum Shape {
    /// `batch-report.schema.json`: the `data` every CLI batch output shares.
    BatchReport,
    /// `catalog.schema.json`: a `schema` answer, the whole envelope.
    Catalog,
    /// `cli-input.schema.json`: what a CLI `--input` value parses to.
    CliInput,
    /// `envelope.schema.json`: the one document every operation answers.
    Envelope,
    /// `error.schema.json`: the `error` member of a failure envelope.
    Error,
    /// `guide.schema.json`: the `data` of `skills.get`.
    Guide,
    /// `registry-entry.schema.json`: one row of the error registry.
    RegistryEntry,
    /// `step.schema.json`: one step of `meta.next`.
    Step,
    /// `stream-line.schema.json`: one line of a stream.
    StreamLine,
    /// `warning-entry.schema.json`: one row of the warning registry.
    WarningEntry,
}

impl Shape {
    /// Every schema of `schema/`, in file-name order.
    pub const ALL: [Shape; 10] = [
        Shape::BatchReport,
        Shape::Catalog,
        Shape::CliInput,
        Shape::Envelope,
        Shape::Error,
        Shape::Guide,
        Shape::RegistryEntry,
        Shape::Step,
        Shape::StreamLine,
        Shape::WarningEntry,
    ];

    /// The file's stem: `envelope`, `registry-entry`.
    pub const fn stem(self) -> &'static str {
        match self {
            Shape::BatchReport => "batch-report",
            Shape::Catalog => "catalog",
            Shape::CliInput => "cli-input",
            Shape::Envelope => "envelope",
            Shape::Error => "error",
            Shape::Guide => "guide",
            Shape::RegistryEntry => "registry-entry",
            Shape::Step => "step",
            Shape::StreamLine => "stream-line",
            Shape::WarningEntry => "warning-entry",
        }
    }

    /// The schema's text, as `schema/` publishes it.
    pub const fn text(self) -> &'static str {
        match self {
            Shape::BatchReport => include_str!("../schema/batch-report.schema.json"),
            Shape::Catalog => include_str!("../schema/catalog.schema.json"),
            Shape::CliInput => include_str!("../schema/cli-input.schema.json"),
            Shape::Envelope => include_str!("../schema/envelope.schema.json"),
            Shape::Error => include_str!("../schema/error.schema.json"),
            Shape::Guide => include_str!("../schema/guide.schema.json"),
            Shape::RegistryEntry => include_str!("../schema/registry-entry.schema.json"),
            Shape::Step => include_str!("../schema/step.schema.json"),
            Shape::StreamLine => include_str!("../schema/stream-line.schema.json"),
            Shape::WarningEntry => include_str!("../schema/warning-entry.schema.json"),
        }
    }

    /// The schema's `$id`: `https://atip.chorok.dev/2/<stem>.schema.json`.
    pub fn id(self) -> String {
        format!("{ID_BASE}{}.schema.json", self.stem())
    }
}

/// The registry of the contract's schemas by `$id`, for a validator of this crate or of a tool's own schemas that `$ref`
/// them (`https://atip.chorok.dev/2/catalog.schema.json#/$defs/data`).
#[cfg(feature = "validate")]
pub fn contract_registry() -> Registry<'static> {
    Shape::ALL
        .iter()
        .fold(Registry::new(), |registry, shape| {
            let contents: Value =
                serde_json::from_str(shape.text()).expect("an embedded contract schema is JSON");
            registry
                .add(shape.id(), Resource::from_contents(contents))
                .expect("an embedded contract schema registers")
        })
        .prepare()
        .expect("the contract's schemas prepare")
}

#[cfg(feature = "validate")]
static REGISTRY: LazyLock<Registry<'static>> = LazyLock::new(contract_registry);

/// A validator of `schema` (JSON Schema draft 2020-12, `format` an annotation only) whose `$ref`s may name the
/// contract's schemas by `$id`. The error says why the schema does not compile.
#[cfg(feature = "validate")]
pub fn compile(schema: &Value) -> Result<Validator, String> {
    jsonschema::options()
        .with_draft(jsonschema::Draft::Draft202012)
        .with_registry(&REGISTRY)
        .build(schema)
        .map_err(|error| error.to_string())
}

/// The validators compiled so far, by the `$ref` they check against.
#[cfg(feature = "validate")]
static COMPILED: LazyLock<Mutex<HashMap<String, Arc<Validator>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

/// The validator of the schema `$ref` names, compiled once.
#[cfg(feature = "validate")]
fn validator_of(reference: String) -> Arc<Validator> {
    let mut compiled = COMPILED
        .lock()
        .expect("no validator compile panics while the cache is held");
    Arc::clone(compiled.entry(reference).or_insert_with_key(|reference| {
        Arc::new(compile(&json!({ "$ref": reference })).expect("a contract schema compiles"))
    }))
}

/// One line per way `value` breaks `validator`: the instance pointer and what is wrong. Empty when it conforms.
#[cfg(feature = "validate")]
pub fn problems_of(validator: &Validator, value: &Value) -> Vec<String> {
    validator
        .iter_errors(value)
        .map(|error| {
            let at = error.instance_path().to_string();
            format!("{} {error}", if at.is_empty() { "/" } else { &at })
        })
        .collect()
}

/// What breaks the contract schema `shape` in `value`: one line per violation, empty when it conforms.
#[cfg(feature = "validate")]
pub fn problems(shape: Shape, value: &Value) -> Vec<String> {
    problems_of(&validator_of(shape.id()), value)
}

/// What breaks the entry `def` of the `$defs` of `shape` in `value` (`envelope` `success`, `catalog` `operation`), or
/// `None` when the schema has no such entry.
#[cfg(feature = "validate")]
pub fn def_problems(shape: Shape, def: &str, value: &Value) -> Option<Vec<String>> {
    let schema: Value =
        serde_json::from_str(shape.text()).expect("an embedded contract schema is JSON");
    schema.get("$defs")?.get(def)?;
    Some(problems_of(
        &validator_of(format!("{}#/$defs/{def}", shape.id())),
        value,
    ))
}

#[cfg(all(test, feature = "validate"))]
mod tests {
    use serde_json::json;

    use super::{def_problems, problems, Shape};

    #[test]
    fn every_contract_schema_compiles_and_names_its_id() {
        for shape in Shape::ALL {
            let schema: serde_json::Value = serde_json::from_str(shape.text()).expect("JSON");
            assert_eq!(schema["$id"], json!(shape.id()), "{}", shape.stem());
            // A value of the wrong kind is refused, so the validator was built.
            assert!(
                !problems(shape, &json!(null)).is_empty(),
                "{}",
                shape.stem()
            );
        }
    }

    #[test]
    fn an_envelope_of_atip_2_validates_and_one_of_atip_1_does_not() {
        let meta = json!({"operation": "members.get", "contract": "atip/2", "contractVersion": "2.0",
            "schemaVersion": "1.0", "tool": "acme", "toolVersion": "1.0.0"});
        assert_eq!(
            problems(
                Shape::Envelope,
                &json!({"ok": true, "data": {}, "meta": meta})
            ),
            Vec::<String>::new()
        );
        let mut old = meta.clone();
        old["command"] = json!("members get");
        assert!(!problems(
            Shape::Envelope,
            &json!({"ok": true, "data": {}, "meta": old})
        )
        .is_empty());
        assert!(def_problems(
            Shape::Envelope,
            "success",
            &json!({"ok": true, "data": 1, "meta": meta})
        )
        .is_some_and(|problems| problems.is_empty()));
        assert!(def_problems(Shape::Envelope, "nothing", &json!({})).is_none());
    }
}
