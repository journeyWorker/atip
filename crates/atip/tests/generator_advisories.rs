//! The advisory of ATIP-0052 1.1 item 5 against the reference tool `acme`: the keywords of its operation schemas that a
//! generator cannot type are the ones `examples/advisories/generator-acme.tsv` lists (`operation`, pointer in its `schemas`
//! answer, what it is), the HTTP catalog being the one the derived OpenAPI document describes. `scripts/check.ts` holds the
//! same file to its own derivation.

use std::path::{Path, PathBuf};

use atip::check::generator_advisories;
use atip::{Binding, Catalog};
use serde_json::Value;

fn examples() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../examples")
}

/// The tool a `schema-<kind>-<tool>[.<rest>].json` file of `core/` answers for.
fn schema_tool(name: &str) -> Option<&str> {
    let rest = name.strip_prefix("schema-")?.strip_suffix(".json")?;
    let (_, tool) = rest.split_once('-')?;
    Some(tool.split('.').next().unwrap_or(tool))
}

/// The HTTP catalog of `acme`, from the `schema-*` answers of `core/`.
fn acme_http() -> Catalog {
    let core = examples().join("core");
    let mut names: Vec<String> = std::fs::read_dir(&core)
        .expect("examples/core")
        .map(|entry| {
            entry
                .expect("an entry")
                .file_name()
                .to_string_lossy()
                .into_owned()
        })
        .filter(|name| schema_tool(name) == Some("acme"))
        .collect();
    names.sort();
    let answers: Vec<Value> = names
        .iter()
        .map(|name| {
            let text = std::fs::read_to_string(core.join(name)).expect("an answer");
            serde_json::from_str(&text).expect("JSON")
        })
        .collect();
    Catalog::from_answers(&answers).project(Binding::Http, false)
}

#[test]
fn the_keywords_of_acme_s_own_schemas_that_a_generator_cannot_type_are_the_recorded_ones() {
    let recorded = std::fs::read_to_string(examples().join("advisories/generator-acme.tsv"))
        .expect("the record");
    let expected: Vec<String> = recorded
        .lines()
        .map(|line| {
            let mut columns = line.split('\t');
            let (operation, pointer, what) = (
                columns.next().unwrap_or_default(),
                columns.next().unwrap_or_default(),
                columns.next().unwrap_or_default(),
            );
            format!("oas.generator-keyword: {operation} {pointer}: {what}")
        })
        .collect();
    assert_eq!(generator_advisories(&acme_http()), expected);
}
