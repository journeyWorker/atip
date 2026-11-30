//! The crate gives every document of `examples/2/` the verdict `scripts/check-2.ts` gives it: a file outside an `invalid/`
//! directory has no problem, a file inside one has at least one. The walk is the one `main()` of check-2.ts does (file
//! classification by name in `core/`, the exchange files of each binding, the `--input` framing files of `cli/`).
//! `cargo test --features validate --test examples_verdict -- --nocapture` prints the first problem of every rejected file.

#![cfg(feature = "validate")]

use std::fs;
use std::path::{Path, PathBuf};

use atip::check::{
    catalog_problems, cli_input_problems, contract_problem, envelope_problems, exchange_problems,
    input_problems, stream_problems, Reference,
};
use atip::schema::{problems, Shape, ID_BASE};
use atip::{derive_input, Binding, Catalog};
use serde_json::{json, Value};

fn examples() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../examples/2")
}

/// The `.json` and `.ndjson` files of a directory, by name; none when it does not exist.
fn files(dir: &Path) -> Vec<String> {
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut names: Vec<String> = entries
        .filter_map(Result::ok)
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .filter(|name| name.ends_with(".json") || name.ends_with(".ndjson"))
        .collect();
    names.sort();
    names
}

fn read(path: &Path) -> String {
    fs::read_to_string(path).unwrap_or_else(|error| panic!("{}: {error}", path.display()))
}

fn parse(text: &str) -> Result<Value, String> {
    serde_json::from_str(text).map_err(|error| format!("not JSON: {error}"))
}

/// The operation an `input-<tool>.<operation>.<case>.json` file (or `cli-input-…`) is for.
fn input_operation(name: &str) -> Option<&str> {
    let rest = name
        .strip_prefix("cli-")
        .unwrap_or(name)
        .strip_prefix("input-")?;
    let mut parts = rest.split('.');
    let (_tool, operation, _case) = (parts.next()?, parts.next()?, parts.next()?);
    Some(operation)
}

/// A catalog with one answer of `core/` replaced by an invalid example's, the derived `Input` following the document so
/// that it is judged by its own rules and not by a stale `schemas` answer.
fn substitute(catalog: &Catalog, answer: &Value) -> Catalog {
    let mut next = catalog.clone();
    let data = answer["data"].clone();
    match data["kind"].as_str() {
        Some("tree") => next.tree = data,
        Some("operation") => {
            let id = data["operation"].as_str().unwrap_or_default().to_string();
            let input = derive_input(&next.full_arguments(&data));
            if let Some(schemas) = next
                .schemas
                .get_mut(&id)
                .and_then(|answer| answer.get_mut("schemas"))
                .and_then(Value::as_object_mut)
            {
                schemas.insert("Input".to_string(), input);
            }
            next.operations.insert(id, data);
        }
        _ => next.insert(data),
    }
    next
}

/// A `schema-error-*` and `schema-warning-*` answer is the registry's entry.
fn entry_problems(catalog: &Catalog, data: &Value) -> Vec<String> {
    let found = |rows: &[Value], entry: &Value| rows.iter().any(|row| row == entry);
    match data["kind"].as_str() {
        Some("error") if !found(&catalog.errors, &data["error"]) => {
            vec!["the entry is not the registry's".to_string()]
        }
        Some("warning") if !found(&catalog.warnings, &data["warning"]) => {
            vec!["the entry is not the warning registry's".to_string()]
        }
        _ => Vec::new(),
    }
}

fn core_file(dir: &Path, name: &str, catalog: &Catalog, invalid: bool) -> Vec<String> {
    let text = read(&dir.join(name));
    if name.ends_with(".ndjson") {
        let lines: Vec<&str> = text.split('\n').filter(|line| !line.is_empty()).collect();
        let mut parsed = Vec::new();
        for line in &lines {
            match parse(line) {
                Ok(value) => parsed.push(value),
                Err(error) => return vec![error],
            }
        }
        if !lines.iter().all(|line| compact(line)) {
            return vec![
                "a stream line holds white space outside strings (every document is compact)"
                    .to_string(),
            ];
        }
        return stream_problems(catalog, &parsed, None);
    }
    let document = match parse(&text) {
        Ok(value) => value,
        Err(error) => return vec![error],
    };
    if name.starts_with("input-") {
        let operation = input_operation(name).and_then(|id| catalog.operation(id));
        let Some(operation) = operation.filter(|_| document.is_object()) else {
            return vec![format!("{name} names no operation of the catalog")];
        };
        return input_problems(catalog, operation, &document, &[]);
    }
    if !document.is_object() {
        return vec!["a document is an object".to_string()];
    }
    if !compact(text.trim_end()) {
        return vec![
            "the document holds white space outside strings (every document is compact)"
                .to_string(),
        ];
    }
    if let Some(tool) = foreign_tool(name) {
        // the answer of another tool (an empty warning registry) stands alone: shape, and its own tool
        if let Some(why) = contract_problem(Shape::Catalog, &document) {
            return vec![why];
        }
        return if document["meta"]["tool"] == tool {
            Vec::new()
        } else {
            vec![format!(
                "meta.tool is not {tool}, the tool the file name gives"
            )]
        };
    }
    if name.starts_with("schema-") {
        if let Some(why) = contract_problem(Shape::Catalog, &document) {
            return vec![why];
        }
        let data = &document["data"];
        let mut out = entry_problems(catalog, data);
        if document["meta"]["schemaVersion"] != "2.0" {
            out.push(format!(
                "a schema answer's schemaVersion is its contract minor 2.0, not {}",
                document["meta"]["schemaVersion"]
            ));
        }
        if data["kind"] == "tree" && data.get("query").is_some() {
            let known = catalog.operation_ids();
            for entry in data["operations"].as_array().into_iter().flatten() {
                if !entry["operation"]
                    .as_str()
                    .is_some_and(|id| known.contains(&id))
                {
                    out.push(format!(
                        "the search answer lists {}, which the catalog lacks",
                        entry["operation"]
                    ));
                }
            }
        } else if invalid {
            out.extend(catalog_problems(&substitute(catalog, &document)));
        }
        return out;
    }
    envelope_problems(catalog, &document, None)
}

/// The tool of a `schema-<kind>-<tool>…` answer when it is not the reference tool `acme`: such an answer is judged by its
/// shape and is no part of the reference catalog.
fn foreign_tool(name: &str) -> Option<&str> {
    let tool = name
        .strip_prefix("schema-")?
        .split('-')
        .nth(1)?
        .split('.')
        .next()?;
    (tool != "acme").then_some(tool)
}

/// Whether a text holds no white space outside strings.
fn compact(text: &str) -> bool {
    let mut in_string = false;
    let mut escaped = false;
    for c in text.chars() {
        if in_string {
            match (escaped, c) {
                (true, _) => escaped = false,
                (false, '\\') => escaped = true,
                (false, '"') => in_string = false,
                _ => {}
            }
        } else if c == '"' {
            in_string = true;
        } else if c.is_whitespace() {
            return false;
        }
    }
    true
}

fn exchange_file(dir: &Path, name: &str, catalog: &Catalog, reference: &Reference) -> Vec<String> {
    let document = match parse(&read(&dir.join(name))) {
        Ok(value) => value,
        Err(error) => return vec![error],
    };
    if name.starts_with("input-") {
        let operation = input_operation(name).and_then(|id| catalog.operation(id));
        return match operation {
            Some(operation) => cli_input_problems(catalog, operation, &document),
            None => contract_problem(Shape::CliInput, &document)
                .into_iter()
                .chain([format!("{name} names no operation of the catalog")])
                .collect(),
        };
    }
    exchange_problems(reference, &document)
}

struct Verdicts {
    wrong: Vec<String>,
    count: usize,
}

impl Verdicts {
    fn report(&mut self, relative: &str, must_pass: bool, found: &[String]) {
        self.count += 1;
        let passed = found.is_empty();
        if must_pass != passed {
            self.wrong.push(format!(
                "{relative}: {}",
                found
                    .first()
                    .map_or("accepted, but it must be rejected", String::as_str)
            ));
        }
        if !must_pass && !passed {
            println!("rejected {relative}: {}", found[0]);
        }
    }
}

#[test]
fn every_example_gets_the_verdict_its_directory_says() {
    let root = examples();
    let mut verdicts = Verdicts {
        wrong: Vec::new(),
        count: 0,
    };

    // schema/2: the files load, their `$id`s are where the contract puts them
    for shape in Shape::ALL {
        let schema: Value = serde_json::from_str(shape.text()).expect("a contract schema is JSON");
        let mut found = Vec::new();
        if schema["$id"] != format!("{ID_BASE}{}.schema.json", shape.stem()) {
            found.push(format!("{}: $id is {}", shape.stem(), schema["$id"]));
        }
        if schema["$schema"] != "https://json-schema.org/draft/2020-12/schema" {
            found.push(format!("{}: $schema is not draft 2020-12", shape.stem()));
        }
        // compiling the shape is what `problems` does first
        let _ = problems(shape, &json!(null));
        verdicts.report(
            &format!("schema/2/{}.schema.json", shape.stem()),
            true,
            &found,
        );
    }

    // the reference catalog, from the valid `schema-*` answers of core/
    let core = root.join("core");
    let answers: Vec<Value> = files(&core)
        .iter()
        .filter(|name| {
            name.starts_with("schema-") && name.ends_with(".json") && foreign_tool(name).is_none()
        })
        .map(|name| serde_json::from_str(&read(&core.join(name))).expect("an example is JSON"))
        .collect();
    let catalog = Catalog::from_answers(&answers);
    let mut reference = Reference {
        catalog: catalog.clone(),
        ..Reference::default()
    };
    for name in files(&core) {
        let stem = name
            .trim_end_matches(".ndjson")
            .trim_end_matches(".json")
            .to_string();
        let text = read(&core.join(&name));
        if name.ends_with(".ndjson") {
            let lines = text.split('\n').filter(|line| !line.is_empty());
            reference.streams.insert(
                stem,
                lines
                    .map(|line| serde_json::from_str(line).expect("a stream line is JSON"))
                    .collect(),
            );
        } else if !name.starts_with("input-") {
            reference.envelopes.insert(
                stem,
                serde_json::from_str(&text).expect("an example is JSON"),
            );
        }
    }
    verdicts.report(
        "core/ the reference catalog of acme",
        true,
        &catalog_problems(&catalog),
    );
    for (binding, stdio) in [(Binding::Http, false), (Binding::Mcp, true)] {
        verdicts.report(
            &format!("the {} catalog projected from it", binding.as_str()),
            true,
            &catalog_problems(&catalog.project(binding, stdio)),
        );
    }

    for name in files(&core) {
        verdicts.report(
            &format!("core/{name}"),
            true,
            &core_file(&core, &name, &catalog, false),
        );
    }
    let invalid = core.join("invalid");
    for name in files(&invalid) {
        verdicts.report(
            &format!("core/invalid/{name}"),
            false,
            &core_file(&invalid, &name, &catalog, true),
        );
    }
    for binding in ["cli", "http", "mcp"] {
        let dir = root.join(binding);
        for name in files(&dir) {
            verdicts.report(
                &format!("{binding}/{name}"),
                true,
                &exchange_file(&dir, &name, &catalog, &reference),
            );
        }
        let invalid = dir.join("invalid");
        for name in files(&invalid) {
            verdicts.report(
                &format!("{binding}/invalid/{name}"),
                false,
                &exchange_file(&invalid, &name, &catalog, &reference),
            );
        }
    }

    assert!(
        verdicts.count > 500,
        "only {} files were walked",
        verdicts.count
    );
    assert!(
        verdicts.wrong.is_empty(),
        "{} of {} files get the wrong verdict:\n{}",
        verdicts.wrong.len(),
        verdicts.count,
        verdicts.wrong.join("\n")
    );
}
