//! The derived surfaces and the renderings of the runtime (`atip::catalog`, `atip::step`) against what the repository's
//! examples record for the reference tool `acme` (`examples/README.md`): the derived schemas of every operation, the
//! HTTP catalog and `GET {base}/v1/openapi.json`, and every CLI, HTTP and MCP request that follows a step of an earlier
//! answer (ATIP-0034 Table T9, ATIP-0037 Table T9, ATIP-0040 Table T9). `examples_verdict` holds the examples to the checker; this test holds the runtime to them.
//!
//! The examples are read from the repository around the crate, so the test runs in a checkout.

use std::path::{Path, PathBuf};

use serde_json::Value;

use atip::catalog::Catalog;
use atip::{Binding, Step};

fn examples() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../examples")
}

fn read(path: &Path) -> Value {
    let text =
        std::fs::read_to_string(path).unwrap_or_else(|error| panic!("{}: {error}", path.display()));
    serde_json::from_str(&text).unwrap_or_else(|error| panic!("{}: {error}", path.display()))
}

/// The files of `dir` (not its subdirectories) whose name matches `keep`, sorted.
fn files(dir: &Path, keep: impl Fn(&str) -> bool) -> Vec<PathBuf> {
    let mut found: Vec<PathBuf> = std::fs::read_dir(dir)
        .unwrap_or_else(|error| panic!("{}: {error}", dir.display()))
        .map(|entry| entry.expect("a directory entry").path())
        .filter(|path| {
            path.is_file()
                && path
                    .file_name()
                    .and_then(|name| name.to_str())
                    .is_some_and(&keep)
        })
        .collect();
    found.sort();
    found
}

/// The tool a `schema-<kind>-<tool>[.<rest>].json` file of `core/` answers for.
fn schema_tool(name: &str) -> Option<&str> {
    let rest = name.strip_prefix("schema-")?.strip_suffix(".json")?;
    let (_, tool) = rest.split_once('-')?;
    Some(tool.split('.').next().unwrap_or(tool))
}

/// The CLI catalog of `acme`, from the `schema-*` answers of `core/`.
fn acme() -> Catalog {
    let answers: Vec<Value> = files(&examples().join("core"), |name| {
        schema_tool(name) == Some("acme")
    })
    .iter()
    .map(|path| read(path))
    .collect();
    let catalog = Catalog::from_answers(&answers);
    assert_eq!((catalog.tool.as_str(), catalog.binding()), ("acme", "cli"));
    catalog
}

/// The recorded sessions of one binding, outside `invalid/`.
fn sessions(binding: &str) -> Vec<(String, Value)> {
    files(&examples().join(binding), |name| {
        name.ends_with(".json") && !name.starts_with("input-")
    })
    .into_iter()
    .map(|path| {
        let name = path
            .file_name()
            .and_then(|name| name.to_str())
            .expect("a UTF-8 name")
            .to_string();
        (name, read(&path))
    })
    .collect()
}

fn exchanges(session: &Value) -> &[Value] {
    session["exchanges"].as_array().expect("exchanges")
}

#[test]
fn the_derived_schemas_of_every_operation_are_its_schemas_answer_s() {
    let catalog = acme();
    assert_eq!(catalog.operation_ids().len(), catalog.operations.len());
    for id in catalog.operation_ids() {
        let operation = catalog.operation(id).expect("an operation document");
        let answer = &catalog.schemas[id]["schemas"];
        assert_eq!(
            catalog.input_schema(operation),
            answer["Input"],
            "{id}: the derived Input differs from the schemas answer"
        );
        for (name, schema) in catalog.operation_schemas(operation) {
            assert_eq!(
                schema,
                answer[name.as_str()],
                "{id}: the derived {name} differs from the schemas answer"
            );
        }
    }
}

#[test]
fn openapi_json_is_the_document_derived_from_the_http_catalog() {
    let http = acme().project(Binding::Http, false);
    assert!(
        http.operation("lint").is_none(),
        "an HTTP catalog has no operation with a path argument"
    );
    let (_, session) = sessions("http")
        .into_iter()
        .find(|(name, _)| name == "openapi.json")
        .expect("http/openapi.json");
    let base = session["base"].as_str().unwrap_or_default();
    let recorded = exchanges(&session)
        .iter()
        .find(|exchange| {
            exchange["request"]["method"] == "GET"
                && exchange["request"]["path"] == format!("{base}/v1/openapi.json")
        })
        .expect("the GET of openapi.json");
    assert_eq!(http.openapi(), recorded["response"]["body"]);
}

/// Every `$ref` value of `value`, wherever it is.
fn refs<'v>(value: &'v Value, found: &mut Vec<&'v str>) {
    match value {
        Value::Object(object) => {
            for (key, member) in object {
                match (key.as_str(), member.as_str()) {
                    ("$ref", Some(reference)) => found.push(reference),
                    _ => refs(member, found),
                }
            }
        }
        Value::Array(items) => {
            for item in items {
                refs(item, found);
            }
        }
        _ => {}
    }
}

#[test]
fn the_derived_document_names_no_published_id_and_every_reference_resolves_in_it() {
    let document = acme().project(Binding::Http, false).openapi();
    let schemas = document["components"]["schemas"]
        .as_object()
        .expect("components.schemas");
    assert!(
        !document.to_string().contains("atip.chorok.dev"),
        "a published $id is left in the derived document"
    );
    assert_eq!(
        schemas["schema.SchemaAnswer"],
        serde_json::json!({"$ref": "#/components/schemas/atip.catalog.data"})
    );
    assert_eq!(
        schemas["skills.get.Guide"],
        serde_json::json!({"$ref": "#/components/schemas/atip.guide"})
    );
    let mut found = Vec::new();
    refs(&document, &mut found);
    for reference in found {
        let name = reference
            .strip_prefix("#/components/schemas/")
            .unwrap_or_else(|| panic!("{reference} leaves the document"));
        assert!(schemas.contains_key(name), "{reference} dangles");
    }
}

/// The envelope an exchange's response carries on its binding.
fn envelope_of<'e>(binding: &str, exchange: &'e Value) -> Option<&'e Value> {
    let response = &exchange["response"];
    match binding {
        "cli" => response["stdout"].as_array()?.last(),
        "mcp" => response["result"].get("structuredContent"),
        _ => Some(&response["body"]),
    }
}

/// An argv in the `--input` form of ATIP-0034 4: after the `words` of the id, an operand (`id`) and `--parent=<p>`
/// move into the `--input` document, read as JSON so that member order carries no meaning; the flags keep their order.
fn comparable(argv: &[Value], words: usize) -> (Vec<String>, serde_json::Map<String, Value>) {
    let mut flags = Vec::new();
    let mut input = serde_json::Map::new();
    for (index, word) in argv.iter().enumerate() {
        let word = word.as_str().expect("a word");
        if let Some(json) = word.strip_prefix("--input=") {
            input.extend(
                serde_json::from_str::<serde_json::Map<String, Value>>(json)
                    .expect("an --input word holds an object"),
            );
        } else if let Some(parent) = word.strip_prefix("--parent=") {
            input.insert("parent".into(), Value::from(parent));
        } else if index >= words && !word.starts_with("--") {
            input.insert("id".into(), Value::from(word));
        } else {
            flags.push(word.to_string());
        }
    }
    (flags, input)
}

#[test]
fn every_request_that_follows_a_step_is_its_rendering_on_the_binding() {
    let cli = acme();
    let mut rendered = 0;
    for binding in ["cli", "http", "mcp"] {
        let catalog = match binding {
            "cli" => cli.clone(),
            "http" => cli.project(Binding::Http, false),
            _ => cli.project(Binding::Mcp, false),
        };
        for (name, session) in sessions(binding) {
            let all = exchanges(&session);
            for (index, exchange) in all.iter().enumerate() {
                let Some(from) = exchange.get("from") else {
                    continue;
                };
                let source =
                    &all[usize::try_from(from["exchange"].as_u64().expect("from.exchange"))
                        .expect("an index")];
                let envelope = envelope_of(binding, source).expect("the earlier answer");
                let step = if from["hint"] == true {
                    &envelope["error"]["hint"]
                } else {
                    &envelope["meta"]["next"]
                        [usize::try_from(from["next"].as_u64().unwrap_or(0)).expect("an index")]
                };
                let step: Step = serde_json::from_value(step.clone()).expect("a step");
                let request = &exchange["request"];
                let at = format!("{binding}/{name} exchange {index}");
                match binding {
                    "cli" => {
                        let argv: Vec<Value> =
                            step.to_argv().into_iter().map(Value::String).collect();
                        let words = step.operation.split('.').count();
                        assert_eq!(
                            comparable(&argv, words),
                            comparable(request["argv"].as_array().expect("argv"), words),
                            "{at}"
                        );
                    }
                    "http" => {
                        let http = step
                            .to_http(&catalog, session["base"].as_str().unwrap_or_default())
                            .expect("the step renders");
                        let body = request
                            .get("body")
                            .filter(|_| !matches!(http.method, "GET" | "DELETE"));
                        assert_eq!(
                            (http.method, http.path.as_str(), http.body.as_ref()),
                            (
                                request["method"].as_str().expect("method"),
                                request["path"].as_str().expect("path"),
                                body
                            ),
                            "{at}"
                        );
                    }
                    _ => {
                        let operation = catalog
                            .operation(&step.operation)
                            .expect("the step's operation");
                        let effect = atip::mcp::tool_effect(
                            operation["effect"].as_str().unwrap_or_default(),
                        )
                        .expect("an effect");
                        let params = step.to_mcp(effect);
                        assert_eq!(
                            (&params["name"], &params["arguments"]),
                            (&request["params"]["name"], &request["params"]["arguments"]),
                            "{at}"
                        );
                    }
                }
                rendered += 1;
            }
        }
    }
    assert!(
        rendered >= 12,
        "the examples render steps on each binding; {rendered} rendered"
    );
}
