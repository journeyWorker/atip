//! The crate gives every document of `examples/` the verdict `scripts/check.ts` gives it: a file outside an `invalid/`
//! directory has no problem, a file inside one has at least one, and its first problem is of the rule its directory's
//! `EXPECTED.tsv` names. The walk is the one `main()` of check.ts does: the files of `core/` by name, the sessions and
//! `--input` documents of each binding.
//! `cargo test -p atip --features validate --test examples_verdict -- --nocapture` prints every wrong verdict.

#![cfg(feature = "validate")]

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use atip::check::{
    catalog_problems, core_file_problems, exchange_file_problems, is_foreign, rule_of, Reference,
};
use atip::schema::{problems, Shape, ID_BASE};
use atip::{Binding, Catalog};
use serde_json::{json, Value};

fn examples() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../examples")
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

fn json(path: &Path) -> Value {
    serde_json::from_str(&read(path)).unwrap_or_else(|error| panic!("{}: {error}", path.display()))
}

/// The first rule `EXPECTED.tsv` names for each invalid file of a directory.
fn expected_rules(dir: &Path) -> BTreeMap<String, String> {
    let Ok(text) = fs::read_to_string(dir.join("EXPECTED.tsv")) else {
        return BTreeMap::new();
    };
    text.lines()
        .filter_map(|line| {
            let mut columns = line.split('\t');
            Some((columns.next()?.to_string(), columns.next()?.to_string()))
        })
        .collect()
}

#[derive(Default)]
struct Verdicts {
    /// Files whose verdict differs from their directory's.
    wrong: Vec<String>,
    /// Invalid files rejected first by another rule than `EXPECTED.tsv` names.
    other_rule: Vec<String>,
    count: usize,
    invalid_count: usize,
}

impl Verdicts {
    fn valid(&mut self, relative: &str, found: &[String]) {
        self.count += 1;
        if let Some(first) = found.first() {
            self.wrong.push(format!("{relative}: {first}"));
        }
    }

    fn invalid(&mut self, relative: &str, found: &[String], expected: Option<&String>) {
        self.count += 1;
        self.invalid_count += 1;
        let Some(first) = found.first() else {
            self.wrong
                .push(format!("{relative}: accepted, but it must be rejected"));
            return;
        };
        match expected {
            Some(rule) if rule == rule_of(first) => {}
            Some(rule) => self.other_rule.push(format!(
                "{relative}: EXPECTED.tsv says {rule}, first rejected by {first}"
            )),
            None => self.other_rule.push(format!(
                "{relative}: not in EXPECTED.tsv, first rejected by {first}"
            )),
        }
    }
}

#[test]
fn every_example_gets_the_verdict_its_directory_says() {
    let root = examples();
    let mut verdicts = Verdicts::default();

    // schema: the files load, their `$id`s are where the contract puts them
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
        verdicts.valid(&format!("schema/{}.schema.json", shape.stem()), &found);
    }

    // the reference catalog, from the `schema-*` answers of acme in core/
    let core = root.join("core");
    let answers: Vec<Value> = files(&core)
        .iter()
        .filter(|name| name.starts_with("schema-") && name.ends_with(".json") && !is_foreign(name))
        .map(|name| json(&core.join(name)))
        .collect();
    let catalog = Catalog::from_answers(&answers);
    let mut reference = Reference {
        catalog: catalog.clone(),
        ..Reference::default()
    };
    for name in files(&core) {
        if let Some(stem) = name.strip_suffix(".ndjson") {
            let lines = read(&core.join(&name))
                .lines()
                .filter(|line| !line.is_empty())
                .map(|line| serde_json::from_str(line).expect("a stream line is JSON"))
                .collect();
            reference.streams.insert(stem.to_string(), lines);
        } else if !name.starts_with("input-") && !name.starts_with("schema-") {
            reference.envelopes.insert(
                name.trim_end_matches(".json").to_string(),
                json(&core.join(&name)),
            );
        }
    }
    verdicts.valid(
        "core/ the reference catalog of acme",
        &catalog_problems(&catalog),
    );
    for (binding, stdio) in [(Binding::Http, false), (Binding::Mcp, true)] {
        verdicts.valid(
            &format!("the {} catalog projected from it", binding.as_str()),
            &catalog_problems(&catalog.project(binding, stdio)),
        );
    }

    for name in files(&core) {
        verdicts.valid(
            &format!("core/{name}"),
            &core_file_problems(&name, &read(&core.join(&name)), &catalog, false),
        );
    }
    let invalid = core.join("invalid");
    let expected = expected_rules(&invalid);
    for name in files(&invalid) {
        let found = core_file_problems(&name, &read(&invalid.join(&name)), &catalog, true);
        verdicts.invalid(&format!("core/invalid/{name}"), &found, expected.get(&name));
    }
    for binding in ["cli", "http", "mcp"] {
        let dir = root.join(binding);
        for name in files(&dir) {
            verdicts.valid(
                &format!("{binding}/{name}"),
                &exchange_file_problems(&name, &json(&dir.join(&name)), &reference),
            );
        }
        let invalid = dir.join("invalid");
        let expected = expected_rules(&invalid);
        for name in files(&invalid) {
            let found = exchange_file_problems(&name, &json(&invalid.join(&name)), &reference);
            verdicts.invalid(
                &format!("{binding}/invalid/{name}"),
                &found,
                expected.get(&name),
            );
        }
    }

    for line in verdicts.wrong.iter().chain(&verdicts.other_rule) {
        println!("{line}");
    }
    println!(
        "{} files walked, {} of them invalid",
        verdicts.count, verdicts.invalid_count
    );
    assert!(
        verdicts.count > 1000,
        "only {} files were walked",
        verdicts.count
    );
    assert!(
        verdicts.wrong.is_empty() && verdicts.other_rule.is_empty(),
        "{} of {} files get the wrong verdict, {} are rejected first by another rule than EXPECTED.tsv names:\n{}",
        verdicts.wrong.len(),
        verdicts.count,
        verdicts.other_rule.len(),
        verdicts.wrong.iter().chain(&verdicts.other_rule).cloned().collect::<Vec<_>>().join("\n")
    );
}
