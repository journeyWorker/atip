//! The derived surfaces and the renderings of `atip::catalog`, `atip::step` and `atip::outcome` against what the
//! repository's examples record for the reference tool `acme` (`examples/2/README.md`): the derived `Input` of every
//! operation, the HTTP catalog and its `schema` answers, `GET {base}/openapi.json`, every CLI and HTTP request that
//! follows a step of an earlier answer (Table T9), and every exit and HTTP status (Table T3).
//!
//! `examples/2/mcp/` still records one MCP tool per operation; the MCP binding moves to the three tools of
//! `atip::mcp`, and its examples follow in their own change, so this test leaves them out until then.
//!
//! The examples are read from the repository around the crate, so the test runs in a checkout.

use std::path::{Path, PathBuf};

use serde_json::Value;

use atip::catalog::Catalog;
use atip::outcome::{http_status, http_success, Outcome};
use atip::{Binding, Step};

fn examples() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../examples/2")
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

/// The CLI catalog of `acme`, from the valid `schema-*` answers of `core/`.
fn acme() -> Catalog {
    let answers: Vec<Value> = files(&examples().join("core"), |name| {
        name.starts_with("schema-")
            && name.ends_with(".json")
            && name
                .split('-')
                .nth(2)
                .is_some_and(|rest| rest.starts_with("acme"))
    })
    .iter()
    .map(|path| read(path))
    .collect();
    let catalog = Catalog::from_answers(&answers);
    assert_eq!((catalog.tool.as_str(), catalog.binding()), ("acme", "cli"));
    catalog
}

/// The recorded exchange files of one binding, outside `invalid/`.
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
fn the_derived_input_of_every_operation_is_its_schemas_answer_s() {
    let catalog = acme();
    assert_eq!(catalog.operation_ids().len(), catalog.operations.len());
    for id in catalog.operation_ids() {
        let operation = catalog.operation(id).expect("an operation document");
        assert_eq!(
            catalog.input_schema(operation),
            catalog.schemas[id]["schemas"]["Input"],
            "{id}: the derived Input differs from the schemas answer"
        );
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
    let recorded = exchanges(&session)
        .iter()
        .find(|exchange| exchange["request"]["path"] == "/api/openapi.json")
        .expect("the GET of openapi.json");
    assert_eq!(http.openapi(), recorded["response"]["body"]);
}

#[test]
fn the_schema_operation_answers_the_projected_catalog_on_http() {
    let cli = acme();
    for (binding, stdio) in [(Binding::Http, false)] {
        let catalog = cli.project(binding, stdio);
        let (_, session) = sessions(binding.as_str())
            .into_iter()
            .find(|(name, _)| name == "schema.json")
            .expect("schema.json");
        for exchange in exchanges(&session) {
            let (arguments, envelope) =
                (&exchange["request"]["body"], &exchange["response"]["body"]);
            let arguments = arguments.as_object().cloned().unwrap_or_default();
            match catalog.schema_answer(&arguments) {
                Ok(data) => assert_eq!(envelope["data"], data, "{binding:?} schema {arguments:?}"),
                Err(code) => assert_eq!(
                    envelope["error"]["code"], code,
                    "{binding:?} schema {arguments:?}"
                ),
            }
        }
    }
}

/// The envelope an exchange's response carries on its binding.
fn envelope_of<'e>(binding: &str, exchange: &'e Value) -> Option<&'e Value> {
    let response = &exchange["response"];
    match binding {
        "cli" => response["stdout"].as_array()?.last(),
        _ => Some(&response["body"]),
    }
}

/// An argv with its `--input=` word read as JSON, so that two renderings that differ only in member order are equal.
fn comparable(argv: &[Value]) -> Vec<Value> {
    argv.iter()
        .map(
            |word| match word.as_str().and_then(|word| word.strip_prefix("--input=")) {
                Some(input) => serde_json::from_str(input).expect("an --input word holds JSON"),
                None => word.clone(),
            },
        )
        .collect()
}

#[test]
fn every_request_that_follows_a_step_is_its_rendering_on_the_binding() {
    let mut rendered = 0;
    for binding in ["cli", "http"] {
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
                let step: Step = serde_json::from_value(
                    envelope["meta"]["next"]
                        [usize::try_from(from["next"].as_u64().unwrap_or(0)).expect("an index")]
                    .clone(),
                )
                .expect("a step of meta.next");
                let request = &exchange["request"];
                match binding {
                    "cli" => {
                        let argv: Vec<Value> =
                            step.to_argv().into_iter().map(Value::String).collect();
                        let recorded = request["argv"].as_array().expect("argv");
                        assert_eq!(
                            comparable(&argv),
                            comparable(recorded),
                            "{name} exchange {index}"
                        );
                    }
                    _ => {
                        let http = step.to_http(session["base"].as_str().unwrap_or_default());
                        assert_eq!(
                            (http.method, http.path.as_str(), &http.body),
                            (
                                request["method"].as_str().expect("method"),
                                request["path"].as_str().expect("path"),
                                &request["body"]
                            ),
                            "{name} exchange {index}"
                        );
                    }
                }
                rendered += 1;
            }
        }
    }
    assert_eq!(
        rendered, 8,
        "the examples render four steps on each of the CLI and HTTP"
    );
}

#[test]
fn every_exit_and_http_status_follows_table_t3() {
    let catalog = acme();
    for binding in ["cli", "http"] {
        for (name, session) in sessions(binding) {
            for (index, exchange) in exchanges(&session).iter().enumerate() {
                let Some(envelope) =
                    envelope_of(binding, exchange).filter(|envelope| envelope["ok"].is_boolean())
                else {
                    continue;
                };
                let ok = envelope["ok"] == Value::Bool(true);
                let outcome = Outcome::of(ok, envelope["error"]["refused"] == Value::Bool(true));
                let response = &exchange["response"];
                let at = format!("{binding}/{name} exchange {index}");
                match binding {
                    "cli" => assert_eq!(response["exit"], Value::from(outcome.exit()), "{at}"),
                    _ => {
                        if !response["body"].is_object() {
                            continue;
                        }
                        let route = exchange["request"]["path"].as_str().unwrap_or_default();
                        let framing = exchange["request"]["method"] != "POST"
                            || route.contains('?')
                            || route.ends_with("/openapi.json")
                            || route == "/.well-known/api-catalog"
                            || exchange["request"]["headers"]["content-type"] != "application/json";
                        let status = if ok {
                            let id = atip::id::of_route("/api", route).unwrap_or_default();
                            http_success(
                                catalog
                                    .operation(&id)
                                    .is_some_and(|op| op.get("async").is_some()),
                            )
                        } else if framing {
                            continue;
                        } else {
                            http_status(envelope["error"]["code"].as_str().expect("a code"))
                        };
                        assert_eq!(response["status"], Value::from(status), "{at}");
                    }
                }
            }
        }
    }
}
