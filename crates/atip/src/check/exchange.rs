//! Recorded exchanges of a binding (CLI binding 6, HTTP binding 3 to 5, MCP binding 2 to 6; Tables T1 to T11): the rules over
//! each request and response, the rendering of a step (T9), and the agreement of an answer with the document of the core
//! it stands for.

use std::collections::{BTreeMap, HashMap};

use serde_json::{json, Map, Value};

use super::argv::parse_argv;
use super::envelope_rules::{contract_problem, envelope_problems};
use super::input::input_problems;
use super::json::{has, is_compact, is_true, list, same, text};
use super::stream::stream_problems;
use super::Request;
use crate::catalog::Catalog;
use crate::doc::Binding;
use crate::outcome::{http_status, http_success, Outcome};
use crate::schema::Shape;
use crate::step::Step;

/// What an exchange file is checked against: the reference tool's catalog (the CLI one, from which each binding's
/// catalog is derived, core 12.2.2) and the documents of the core a `scenario` names.
#[derive(Debug, Clone, Default)]
pub struct Reference {
    /// The CLI catalog of the reference tool.
    pub catalog: Catalog,
    /// The envelopes of the core by scenario name (`report-acme-member_list-page-1`).
    pub envelopes: BTreeMap<String, Value>,
    /// The lines of the streams of the core by scenario name (`stream-acme-build`).
    pub streams: BTreeMap<String, Vec<Value>>,
}

/// One server-sent event: its `event:` and `data:` fields, and every other line.
struct SseEvent<'a> {
    event: Option<&'a str>,
    data: Option<&'a str>,
    other: Vec<&'a str>,
}

/// The events of an `text/event-stream` body (HTTP binding 5.3): blocks separated by a blank line.
fn sse_events(body: &str) -> Vec<SseEvent<'_>> {
    body.split("\n\n")
        .filter(|block| !block.is_empty())
        .map(|block| {
            let mut event = SseEvent {
                event: None,
                data: None,
                other: Vec::new(),
            };
            for line in block.split('\n') {
                if let Some(name) = line.strip_prefix("event: ") {
                    event.event = Some(name);
                } else if let Some(data) = line.strip_prefix("data: ") {
                    event.data = Some(data);
                } else {
                    event.other.push(line);
                }
            }
            event
        })
        .collect()
}

/// The `schema` operation answers the catalog's own documents (core 12.1), in the binding's projection: `args` are the
/// arguments of the request. Arguments that break the `schema` operation's own input rules (a constraint such as
/// `schemas` without `operation`) are refused as input before any lookup (core 4.4).
pub fn schema_answer_problems(
    catalog: &Catalog,
    envelope: &Value,
    args: &Map<String, Value>,
) -> Vec<String> {
    let broken = catalog.operation("schema").filter(|operation| {
        !input_problems(catalog, operation, &Value::Object(args.clone()), &[]).is_empty()
    });
    let expected = catalog.schema_answer(args);
    let meta = &envelope["meta"];
    if is_true(&envelope["ok"]) {
        if broken.is_some() {
            return vec![format!(
                "the schema operation answers although {} breaks its input rules",
                Value::Object(args.clone())
            )];
        }
        let Ok(data) = expected else {
            return vec![format!(
                "the schema operation answers although {} names nothing",
                Value::Object(args.clone())
            )];
        };
        let mut out = Vec::new();
        if !same(&envelope["data"], &data) {
            out.push("the schema answer differs from the catalog's document".to_string());
        }
        if meta["operation"] != "schema" || meta["schemaVersion"] != "2.0" {
            out.push(
                "a schema answer has meta.operation schema and meta.schemaVersion 2.0".to_string(),
            );
        }
        return out;
    }
    let code = text(&envelope["error"]["code"]);
    if let Some(operation) = broken {
        let declared = list(&operation["constraints"])
            .iter()
            .any(|constraint| constraint["code"] == *code);
        return if code == "INPUT_INVALID" || declared {
            Vec::new()
        } else {
            vec![format!(
                "the schema operation refuses input that breaks its rules with {code}, expected INPUT_INVALID"
            )]
        };
    }
    match expected {
        Err(wanted) if wanted == code => {
            // a registry that holds nothing has nothing to expect: an `expected` is never empty (core 6.6.2)
            let bad = has(&envelope["error"], "expected")
                && args.contains_key("warning")
                && catalog.warnings.is_empty();
            if bad {
                vec![
                    "an unknown warning on an empty warning registry carries no expected (core 6.6.2)"
                        .to_string(),
                ]
            } else {
                Vec::new()
            }
        }
        Err(wanted) => vec![format!(
            "the schema operation refuses with {code}, expected {wanted}"
        )],
        Ok(_) => vec![format!(
            "the schema operation refuses with {code}, expected undefined"
        )],
    }
}

fn is_stream(operation: &Value) -> bool {
    list(&operation["outputs"])
        .iter()
        .any(|output| output["kind"] == "stream")
}

/// The problems of a `schema` answer or of any other envelope of an operation: the schema operation's success is judged by
/// `catalog.schema.json` and the catalog's own documents.
fn answer_problems(
    catalog: &Catalog,
    operation: Option<&Value>,
    envelope: &Value,
    request: &Request,
    judge_refusal: bool,
) -> Vec<String> {
    if operation.is_some_and(|op| op["operation"] == "schema") && is_true(&envelope["ok"]) {
        let mut out: Vec<String> = contract_problem(Shape::Catalog, envelope)
            .into_iter()
            .collect();
        out.extend(schema_answer_problems(
            catalog,
            envelope,
            &request.arguments,
        ));
        return out;
    }
    let mut out = envelope_problems(catalog, envelope, Some(request));
    if judge_refusal && operation.is_some_and(|op| op["operation"] == "schema") {
        out.extend(schema_answer_problems(
            catalog,
            envelope,
            &request.arguments,
        ));
    }
    out
}

fn cli_exchange(exchange: &Value, catalog: &Catalog) -> Vec<String> {
    let mut out = Vec::new();
    let words: Option<Vec<String>> = exchange["request"]["argv"].as_array().and_then(|argv| {
        argv.iter()
            .map(|word| word.as_str().map(str::to_string))
            .collect()
    });
    let Some(argv) = words else {
        return vec!["request.argv is a list of words without the tool name".to_string()];
    };
    let parsed = parse_argv(catalog, &argv);
    out.extend(
        parsed
            .problems
            .iter()
            .filter(|p| !p.starts_with("INPUT_CONFLICT"))
            .cloned(),
    );
    if !argv.iter().any(|word| word == "--json") {
        out.push("the request has no --json".to_string());
    }
    let response = &exchange["response"];
    let stdout = list(&response["stdout"]);
    if !response["exit"].is_number() {
        out.push("the response has an exit status".to_string());
        return out;
    }
    if stdout.is_empty() {
        out.push("stdout holds at least one document".to_string());
        return out;
    }
    let request = Request {
        operation: parsed.operation.clone(),
        attempted: Some(parsed.attempted.clone()),
        arguments: parsed.arguments.clone(),
        batch: parsed.batch.clone(),
    };
    let operation = parsed
        .operation
        .as_deref()
        .and_then(|id| catalog.operation(id));
    let streams = operation.is_some_and(is_stream);
    if stdout.len() > 1 && !streams {
        out.push("stdout holds exactly one document unless the operation streams".to_string());
        return out;
    }
    let envelope: &Value;
    if stdout.len() > 1 || stdout[0]["type"] == "start" {
        out.extend(stream_problems(catalog, stdout, Some(&request)));
        envelope = &stdout[stdout.len() - 1]["result"];
        if !envelope.is_object() {
            return out;
        }
        if !streams {
            out.push("several stdout lines on an operation without a stream output".to_string());
        }
    } else {
        envelope = &stdout[0];
        if !envelope.is_object() || !envelope["ok"].is_boolean() {
            out.push("stdout is one envelope".to_string());
            return out;
        }
        if streams && is_true(&envelope["ok"]) {
            out.push("a stream operation's success is a stream".to_string());
        }
        out.extend(answer_problems(
            catalog, operation, envelope, &request, true,
        ));
    }
    let exit = Outcome::of(
        is_true(&envelope["ok"]),
        is_true(&envelope["error"]["refused"]),
    )
    .exit();
    if response["exit"] != exit {
        out.push(format!(
            "exit {}, but the outcome is {exit} (T3)",
            text(&response["exit"])
        ));
    }
    out
}

/// The headers of a message by lower-case name.
fn headers(value: &Value) -> HashMap<String, String> {
    value
        .as_object()
        .into_iter()
        .flatten()
        .map(|(name, value)| (name.to_lowercase(), text(value).into_owned()))
        .collect()
}

/// The `WWW-Authenticate` challenge of a 401 (HTTP binding 4.3.4): a Bearer one follows RFC 6750 section 3; another
/// scheme is the deployment's.
fn challenge_problems(challenge: Option<&str>, reason: Option<&str>) -> Vec<String> {
    let Some(challenge) = challenge else {
        return vec!["401 carries WWW-Authenticate".to_string()];
    };
    let challenge_trim = challenge.trim_start();
    let Some(scheme) = challenge_trim
        .get(..6)
        .filter(|s| s.eq_ignore_ascii_case("bearer"))
    else {
        return Vec::new();
    };
    let rest = &challenge_trim[scheme.len()..];
    if rest.chars().next().is_some_and(|c| !c.is_whitespace()) {
        return Vec::new();
    }
    let params = rest.trim();
    if params.is_empty() {
        return vec![format!(
            "the Bearer challenge {challenge:?} is bare: it carries at least a realm (RFC 6750 3, HTTP binding 4.3.4)"
        )];
    }
    let has_param = |name: &str, value: Option<&str>| {
        params.split([',', ' ', '\t', '\n']).any(|part| {
            part.split_once('=').is_some_and(|(key, found)| {
                key.trim().eq_ignore_ascii_case(name)
                    && value.is_none_or(|want| found.trim() == want)
            })
        })
    };
    if reason == Some("MISSING") && has_param("error", None) {
        return vec![format!(
            "the challenge {challenge:?} carries an error attribute although the request presented no credential (RFC 6750 3.1, HTTP binding 4.3.4)"
        )];
    }
    if matches!(reason, Some("INVALID" | "EXPIRED"))
        && !has_param("error", Some("\"invalid_token\""))
    {
        return vec![format!(
            "the challenge {challenge:?} for an invalid or expired credential carries error=\"invalid_token\" (RFC 6750 3.1, HTTP binding 4.3.4)"
        )];
    }
    Vec::new()
}

/// One request and response of the HTTP binding (HTTP binding 2 to 6): discovery, the order of Table T10 with the
/// session's `authentication` (`{credentials, open}`: the `Authorization` values the deployment accepts and the operations
/// that answer without a caller; without it the deployment takes no credential), then the outcome of Table T3.
fn http_exchange(
    exchange: &Value,
    catalog: &Catalog,
    base: &str,
    authentication: &Value,
) -> Vec<String> {
    let mut out = Vec::new();
    let (request, response) = (&exchange["request"], &exchange["response"]);
    let (request_headers, response_headers) =
        (headers(&request["headers"]), headers(&response["headers"]));
    let path = text(&request["path"]).into_owned();
    let header = |name: &str| response_headers.get(name).map(String::as_str);
    let openapi_path = format!("{base}/openapi.json");
    // discovery routes take GET and HEAD whatever their query string or body (HTTP binding 5.2.2, T10 step 1)
    let route_path = path.split('?').next().unwrap_or_default();
    let discovery = route_path == openapi_path || route_path == "/.well-known/api-catalog";
    if matches!(request["method"].as_str(), Some("GET" | "HEAD")) && discovery {
        // T10 steps 4 and 6 on a discovery route (HTTP binding 5.2.2): an invalid credential is refused, and a request
        // without one answers where `schema` does
        if authentication.is_object() {
            let credential = request_headers.get("authorization");
            let valid = |credential: &String| {
                list(&authentication["credentials"])
                    .iter()
                    .any(|valid| text(valid) == credential.as_str())
            };
            let schema_open = list(&authentication["open"])
                .iter()
                .any(|open| open == "schema");
            let refusal = match credential {
                Some(credential) if !valid(credential) => Some(["INVALID", "EXPIRED"].as_slice()),
                None if !schema_open => Some(["MISSING"].as_slice()),
                _ => None,
            };
            if let Some(reasons) = refusal {
                let error = &response["body"]["error"];
                if response["status"] != 401
                    || error["code"] != "AUTHENTICATION_REQUIRED"
                    || !reasons.iter().any(|reason| error["reason"] == *reason)
                {
                    out.push(format!(
                        "a discovery route answers this request 401 AUTHENTICATION_REQUIRED, reason {} (T10 step {}, HTTP binding 5.2.2)",
                        reasons.join(" or "),
                        if reasons[0] == "MISSING" { 6 } else { 4 }
                    ));
                }
                out.extend(challenge_problems(
                    header("www-authenticate"),
                    error["reason"].as_str(),
                ));
                if response["body"].is_object() {
                    out.extend(envelope_problems(catalog, &response["body"], None));
                }
                return out;
            }
        }
        if response["status"] != 200 {
            out.push("discovery answers 200".to_string());
        }
        if request["method"] == "HEAD" {
            if !response.get("body").is_none_or(Value::is_null) {
                out.push(
                    "HEAD answers the headers of GET and no body (RFC 9110 9.3.2)".to_string(),
                );
            }
            if !header("content-type").is_some_and(|kind| kind.starts_with("application/")) {
                out.push("a discovery route has an application/ content type".to_string());
            }
        } else if route_path.ends_with("openapi.json") {
            if !same(&response["body"], &catalog.openapi()) {
                out.push("openapi.json differs from the document derived from the catalog (core: self-description)".to_string());
            }
            if !header("content-type").is_some_and(|kind| kind.starts_with("application/")) {
                out.push("openapi.json has an application/ content type".to_string());
            }
        } else {
            let service = &response["body"]["linkset"][0]["service-desc"][0];
            if !text(&service["href"]).ends_with(&openapi_path) || !service.is_object() {
                out.push(
                    "the api-catalog links the service-desc openapi.json (RFC 9727)".to_string(),
                );
            }
        }
        return out;
    }
    // a path outside the base names no operation and no group: it is judged as an unknown route (T10 step 5)
    let outside = !path.starts_with(&format!("{base}/")) && path != base;
    let route = if outside {
        path.as_str()
    } else {
        &path[base.len()..]
    };
    let (route, query) = match route.split_once('?') {
        Some((route, query)) => (route, Some(query)),
        None => (route, None),
    };
    let id = route
        .split('/')
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join("_");
    let operation = catalog.operation(&id).filter(|_| !outside);
    let body = &response["body"];
    let arguments: Map<String, Value> = request["body"].as_object().cloned().unwrap_or_default();
    let attempted = if outside { "~".to_string() } else { id.clone() };
    let context = Request {
        operation: operation.map(|_| id.clone()),
        attempted: Some(attempted.clone()),
        arguments,
        batch: None,
    };
    if let Value::String(stream) = body {
        let events = sse_events(stream);
        let mut lines = Vec::new();
        for event in &events {
            if !event.other.is_empty() {
                out.push(format!(
                    "an SSE event has fields other than event and data: {}",
                    event.other.join(" | ")
                ));
            }
            let (Some(data), Some(name)) = (event.data, event.event) else {
                out.push("every SSE event has event: and data:".to_string());
                if let Some(Ok(line)) = event.data.map(serde_json::from_str::<Value>) {
                    lines.push(line);
                }
                continue;
            };
            if !is_compact(data) {
                out.push("an SSE event's data is compact JSON".to_string());
            }
            match serde_json::from_str::<Value>(data) {
                Ok(line) => {
                    if line["type"] != name {
                        out.push(format!(
                            "event: {name} is not the line's type {}",
                            text(&line["type"])
                        ));
                    }
                    lines.push(line);
                }
                Err(error) => out.push(format!("an SSE event's data is not JSON: {error}")),
            }
        }
        out.extend(stream_problems(catalog, &lines, Some(&context)));
        if response["status"] != 200 {
            out.push("a stream answers 200; the end event decides the outcome".to_string());
        }
        if header("content-type") != Some("text/event-stream") {
            out.push("a stream has Content-Type text/event-stream".to_string());
        }
        return out;
    }
    if !body.is_object() || !body["ok"].is_boolean() {
        return vec!["the response body is one envelope".to_string()];
    }
    let error = body.get("error").filter(|error| error.is_object());
    let request_body = request.get("body");
    // `meta.operation` and `meta.schemaVersion` follow the route (core 5.6, 5.8, T10 4.3.1)
    let unresolved_meta = |code: &str, resolved: bool| -> Vec<String> {
        let meta = &body["meta"];
        let mut problems = Vec::new();
        if resolved && meta["operation"] != id {
            problems.push(format!(
                "{code}: the route resolved to {id}, so every answer carries meta.operation {id} (core 5.6)"
            ));
        }
        if !resolved && !meta["operation"].is_null() && code != "OPERATION_REQUIRED" {
            problems.push(format!(
                "{code} is answered before the route resolves: no meta.operation (core 5.6)"
            ));
        }
        let version = if resolved && operation.is_some() {
            catalog.schema_version(&id)
        } else {
            "1.0"
        };
        if meta["schemaVersion"] != version {
            problems.push(format!(
                "{code}: meta.schemaVersion is {}, the version of the output the request would have produced is {version} (core 5.8)",
                text(&meta["schemaVersion"])
            ));
        }
        problems
    };
    // Table T10, in its order: the first step that fails answers
    let declared = authentication.is_object();
    let credential = request_headers.get("authorization");
    let caller = credential.is_some_and(|credential| {
        list(&authentication["credentials"])
            .iter()
            .any(|valid| text(valid) == credential.as_str())
    });
    let open = |id: &str| list(&authentication["open"]).iter().any(|open| open == id);
    let requires_caller = declared && catalog.operation_ids().iter().any(|id| !open(id));
    // a request has a body when it declares a length above 0 or any Transfer-Encoding (HTTP binding 2.2.2)
    let length = match request_body {
        None => 0,
        Some(Value::String(text)) => text.len(),
        Some(document) => document.to_string().len(),
    };
    let has_body = length > 0 || request_headers.contains_key("transfer-encoding");
    let max = operation
        .and_then(|op| op["input"]["maxBytes"].as_u64())
        .unwrap_or(u64::MAX);
    let media = request_headers
        .get("content-type")
        .and_then(|value| value.split(';').next())
        .map(|media| media.trim().to_lowercase());
    let mut want_code = "INPUT_INVALID";
    let mut want_reasons: &[&str] = &["SYNTAX"];
    let mut resolved = false;
    let expected: Option<u16> = if request["method"] != "POST" || discovery {
        Some(405)
    } else if has_body && media.as_deref() != Some("application/json") {
        Some(415)
    } else if query.is_some() {
        Some(400)
    } else if declared && credential.is_some() && !caller {
        (want_code, want_reasons) = ("AUTHENTICATION_REQUIRED", &["INVALID", "EXPIRED"]);
        Some(401)
    } else if operation.is_none() && !caller && requires_caller {
        (want_code, want_reasons) = ("AUTHENTICATION_REQUIRED", &["MISSING"]);
        Some(401)
    } else if operation.is_none() && !outside && (id.is_empty() || catalog.groups.contains_key(&id))
    {
        (want_code, want_reasons) = ("OPERATION_REQUIRED", &[]);
        Some(400)
    } else if operation.is_none() {
        (want_code, want_reasons) = ("OPERATION_NOT_FOUND", &[]);
        Some(404)
    } else if declared && !caller && !open(&id) {
        (want_code, want_reasons) = ("AUTHENTICATION_REQUIRED", &["MISSING"]);
        Some(401)
    } else if u64::try_from(length).unwrap_or(u64::MAX) > max {
        (want_code, want_reasons, resolved) = ("INPUT_TOO_LARGE", &["TOO_MANY_BYTES"], true);
        Some(413)
    } else if request_body.is_some_and(|body| body.as_str().is_some_and(|text| !text.is_empty())) {
        (want_reasons, resolved) = (&["NOT_JSON"], true);
        Some(400)
    } else if request_body.is_some_and(|body| !body.is_string() && !body.is_object()) {
        (want_reasons, resolved) = (&["NOT_OBJECT"], true);
        Some(400)
    } else {
        None
    };
    if let Some(expected) = expected {
        let Some(error) = error else {
            out.push("a request that cannot be answered gets a failure envelope".to_string());
            return out;
        };
        if error["code"] != want_code {
            out.push(format!(
                "the failure of T10 {expected} is {want_code}, not {} (the first step that fails answers)",
                text(&error["code"])
            ));
        }
        let reason = error.get("reason").and_then(Value::as_str);
        let reason_ok = match reason {
            Some(reason) => want_reasons.contains(&reason),
            None => want_reasons.is_empty(),
        };
        if !reason_ok {
            out.push(format!(
                "the failure of T10 {expected} has reason {}, not {}",
                if want_reasons.is_empty() {
                    "undefined".to_string()
                } else {
                    want_reasons.join(" or ")
                },
                reason.unwrap_or("undefined")
            ));
        }
        if matches!(want_code, "INPUT_INVALID" | "INPUT_TOO_LARGE") && error["field"] != "" {
            out.push(format!(
                "a framing failure names the document as a whole: field \"\" (T10), not {}",
                error
                    .get("field")
                    .map_or_else(|| "undefined".to_string(), Value::to_string)
            ));
        }
        let wire_request = Request {
            operation: resolved.then(|| id.clone()),
            attempted: Some(attempted),
            arguments: Map::new(),
            batch: None,
        };
        out.extend(envelope_problems(catalog, body, Some(&wire_request)));
        out.extend(unresolved_meta(want_code, resolved));
        if response["status"] != expected {
            out.push(format!(
                "status {}, expected {expected} (T1, T10)",
                text(&response["status"])
            ));
        }
        let allow = if discovery { "GET, HEAD" } else { "POST" };
        if expected == 405 && header_of(&response_headers, "allow") != Some(allow) {
            out.push(format!("405 carries Allow: {allow}"));
        }
        if expected == 401 {
            out.extend(challenge_problems(header("www-authenticate"), reason));
            if reason == Some("MISSING") {
                for member in ["hint", "field", "expected"] {
                    if has(error, member) {
                        out.push(format!(
                            "a 401 MISSING tells a caller without a credential nothing: no error.{member} (HTTP binding 4.3.3)"
                        ));
                    }
                }
            }
        }
        if header("content-type") != Some("application/json") {
            out.push("the response has Content-Type application/json".to_string());
        }
        return out;
    }
    out.extend(answer_problems(catalog, operation, body, &context, true));
    if body["error"]["code"] == "AUTHENTICATION_REQUIRED"
        && declared
        && (caller || (credential.is_none() && open(&id)))
    {
        out.push(format!(
            "{id} answers this request without a caller or has one: AUTHENTICATION_REQUIRED is not its answer (T10 steps 4 to 6)"
        ));
    }
    let status = if is_true(&body["ok"]) {
        http_success(operation.is_some_and(|op| has(op, "async")))
    } else {
        http_status(&text(&body["error"]["code"]))
    };
    if response["status"] != status {
        out.push(format!(
            "status {}, but the outcome is {status} (T3)",
            text(&response["status"])
        ));
    }
    if status == 401 && header("www-authenticate").is_none() {
        out.push("401 carries WWW-Authenticate".to_string());
    }
    if header("content-type") != Some("application/json") {
        out.push("the response has Content-Type application/json".to_string());
    }
    if operation.is_some_and(is_stream) && is_true(&body["ok"]) {
        out.push("a stream operation's success is text/event-stream".to_string());
    }
    out
}

/// One request of the MCP binding (MCP binding 2 to 6): the protocol fields of MCP `2026-07-28` before anything else
/// (`-32602` without them, an `initialize` among them; `-32022` for another revision), `resultType` on every result,
/// `server/discover` and its `instructions` line, the fixed `tools/list` with its caching hints, the resolution order
/// of a call (an unknown tool name is a JSON-RPC error; a missing or unknown operation, a wrong tool and a size over
/// `input.maxBytes` are refusals in the result), `structuredContent` mirrored by one compact text block, `isError`,
/// and progress notifications.
fn mcp_exchange(exchange: &Value, catalog: &Catalog) -> Vec<String> {
    let mut out = Vec::new();
    let (request, response) = (&exchange["request"], &exchange["response"]);
    let notes = list(&exchange["notifications"]);
    if request["jsonrpc"] != "2.0"
        || response["jsonrpc"] != "2.0"
        || request["id"] != response["id"]
    {
        out.push("a JSON-RPC request and its response share the id".to_string());
    }
    let has_result = response.get("result").is_some();
    if let Some(wanted) = crate::mcp::protocol_error(&request["params"]) {
        let error = &response["error"];
        let version = text(&request["params"]["_meta"][crate::mcp::VERSION_KEY]).into_owned();
        if wanted["code"] == crate::mcp::INVALID_PARAMS {
            if error["code"] != crate::mcp::INVALID_PARAMS || has_result {
                out.push("a request without the protocol fields of MCP 2026-07-28 in _meta (an initialize among them) is the JSON-RPC error -32602, never a result (binding-mcp 2.3.1)".to_string());
            }
        } else if error["code"] != crate::mcp::UNSUPPORTED_PROTOCOL_VERSION || has_result {
            out.push(format!("a request of revision {version} is the JSON-RPC error -32022, never a result (binding-mcp 2.3.2)"));
        } else if !same(&error["data"], &wanted["data"]) {
            out.push(format!(
                "the -32022 error carries data {{supported: [\"{}\"], requested: \"{version}\"}}",
                crate::mcp::REVISION
            ));
        }
        return out;
    }
    if has_result && response["result"]["resultType"] != "complete" {
        out.push(r#"every result has resultType "complete" (binding-mcp 3.1, 2.2.4)"#.to_string());
    }
    let result = &response["result"];
    if request["method"] == "server/discover" {
        if !result.is_object() {
            out.push("server/discover answers a result (binding-mcp 5.1.4)".to_string());
            return out;
        }
        if result["supportedVersions"] != json!([crate::mcp::REVISION]) {
            out.push(format!(
                "server/discover names the one supported version {}",
                crate::mcp::REVISION
            ));
        }
        if !result["capabilities"]["tools"].is_object() {
            out.push("server/discover declares the tools capability".to_string());
        }
        if result["cacheScope"] != "public" || result["ttlMs"].as_u64().is_none() {
            out.push(
                "server/discover has cacheScope public and an integer ttlMs of at least 0"
                    .to_string(),
            );
        }
        out.extend(crate::mcp::instructions_problem(
            &text(&result["instructions"]),
            catalog.level() == "L2",
        ));
        return out;
    }
    if request["method"] == "tools/list" {
        if !result.is_object() {
            out.push(
                "tools/list answers a result: the server takes no initialize first (binding-mcp 2.3)"
                    .to_string(),
            );
            return out;
        }
        if !same(&result["tools"], &Value::Array(crate::mcp::tools_list())) {
            out.push("tools/list is the fixed list of three umbrella tools, read, write, destructive, in that order (MCP binding 5.2)".to_string());
        }
        if result.get("nextCursor").is_some() {
            out.push("tools/list has no nextCursor".to_string());
        }
        if result["ttlMs"] != crate::mcp::TOOLS_LIST_TTL_MS || result["cacheScope"] != "public" {
            out.push("tools/list has the fixed caching hints ttlMs 86400000 and cacheScope public (binding-mcp 5.2.1)".to_string());
        }
        return out;
    }
    if request["method"] != "tools/call" {
        if response["error"]["code"] != -32601 {
            out.push(format!(
                "method {} is none of server/discover, tools/list, tools/call: the JSON-RPC error -32601 (binding-mcp 2.3.3)",
                text(&request["method"])
            ));
        }
        return out;
    }
    let params = &request["params"];
    let tool = text(&params["name"]).into_owned();
    let token = params["_meta"].get("progressToken");
    let tool_names: Vec<Value> = crate::mcp::TOOLS
        .iter()
        .map(|effect| json!(crate::mcp::tool_name(*effect)))
        .collect();
    let Some(called) = crate::mcp::tool_effect(&tool) else {
        let error = &response["error"];
        if !error.is_object() || error["code"] != crate::mcp::INVALID_PARAMS {
            out.push("an unknown MCP tool name is the JSON-RPC error -32602 (T1)".to_string());
            return out;
        }
        let envelope = &error["data"];
        if !envelope.is_object() {
            out.push("the -32602 error carries the failure envelope as data".to_string());
            return out;
        }
        if envelope["error"]["code"] != "OPERATION_NOT_FOUND" {
            out.push("an unknown MCP tool name is OPERATION_NOT_FOUND".to_string());
        } else if !same(&envelope["error"]["expected"], &Value::Array(tool_names)) {
            out.push("expected lists the three tool names".to_string());
        }
        out.extend(envelope_problems(catalog, envelope, None));
        if response["result"].is_object() {
            out.push("an unknown MCP tool name has no result".to_string());
        }
        return out;
    };
    let result = &response["result"];
    if !result.is_object() {
        out.push("a call of an umbrella tool answers a result".to_string());
        return out;
    }
    let envelope = &result["structuredContent"];
    if !envelope.is_object() {
        out.push("structuredContent is the envelope".to_string());
        return out;
    }
    let content = list(&result["content"]);
    match content {
        [block] if block["type"] == "text" => {
            let body = text(&block["text"]);
            if !serde_json::from_str::<Value>(&body).is_ok_and(|parsed| same(&parsed, envelope)) {
                out.push("the text block mirrors structuredContent".to_string());
            }
            if !is_compact(&body) {
                out.push("the text block holds compact JSON".to_string());
            }
        }
        _ => out.push("content is one text block".to_string()),
    }
    if result["isError"] != Value::Bool(envelope["ok"] == false) {
        out.push("isError is true exactly when ok is false (T3)".to_string());
    }
    let tool_arguments = &params["arguments"];
    let error = envelope.get("error").filter(|error| error.is_object());
    let fail =
        |out: &mut Vec<String>, code: &str, reason: Option<&str>, request: Option<&Request>| {
            let reason_matches = error
                .and_then(|error| error.get("reason"))
                .and_then(Value::as_str)
                == reason;
            if !error.is_some_and(|error| error["code"] == code) || !reason_matches {
                out.push(format!(
                    "the call is refused with {code}{}",
                    reason.map_or_else(String::new, |reason| format!(" reason {reason}"))
                ));
            }
            out.extend(envelope_problems(catalog, envelope, request));
        };
    let Some(operation) = tool_arguments["operation"].as_str() else {
        let reason = if tool_arguments.get("operation").is_none() {
            "MISSING_ARGUMENT"
        } else {
            "INVALID_VALUE"
        };
        fail(&mut out, "INPUT_INVALID", Some(reason), None);
        return out;
    };
    let Some(document) = catalog.operation(operation) else {
        let code = if catalog.groups.contains_key(operation) {
            "OPERATION_REQUIRED"
        } else {
            "OPERATION_NOT_FOUND"
        };
        let named = Request {
            attempted: Some(operation.to_string()),
            ..Request::default()
        };
        fail(&mut out, code, None, Some(&named));
        return out;
    };
    let inner: Map<String, Value> = tool_arguments["arguments"]
        .as_object()
        .cloned()
        .unwrap_or_default();
    let context = Request {
        operation: Some(operation.to_string()),
        attempted: Some(operation.to_string()),
        arguments: inner.clone(),
        batch: None,
    };
    if document["effect"] != crate::mcp::tool_name(called) {
        // the tool of another effect (MCP binding 2.1.3): refused, and the hint renders through the right tool
        let wrong = error.is_some_and(|error| {
            error["code"] == "INPUT_INVALID"
                && error["reason"] == "WRONG_TOOL"
                && error["refused"] == true
        });
        if !wrong {
            out.push(format!(
                "{operation} has effect {}: through {tool} it is INPUT_INVALID, reason WRONG_TOOL, refused",
                text(&document["effect"])
            ));
        }
        let hint = error
            .map(|error| &error["hint"])
            .filter(|hint| hint.is_object());
        let same_step = hint.is_some_and(|hint| {
            hint["operation"] == operation
                && same(
                    hint.get("arguments").unwrap_or(&json!({})),
                    &Value::Object(inner.clone()),
                )
                && hint.get("missing").is_none()
        });
        if !same_step {
            out.push(
                "the WRONG_TOOL hint is the same step: the operation with the arguments given"
                    .to_string(),
            );
        }
        out.extend(envelope_problems(catalog, envelope, Some(&context)));
        return out;
    }
    if error.is_some_and(|error| error["reason"] == "WRONG_TOOL") {
        out.push("WRONG_TOOL for an operation called through the tool of its effect".to_string());
    }
    // the size, once the operation resolved and before the input document is read (MCP binding 2.1.2 step 5)
    let bytes = tool_arguments
        .get("arguments")
        .map_or(2, |given| given.to_string().len());
    let max = document["input"]["maxBytes"].as_u64().unwrap_or(u64::MAX);
    if u64::try_from(bytes).unwrap_or(u64::MAX) > max {
        let too_large = error.is_some_and(|error| {
            error["code"] == "INPUT_TOO_LARGE"
                && error["reason"] == "TOO_MANY_BYTES"
                && error["field"] == ""
        });
        if !too_large {
            out.push(format!(
                "arguments of {bytes} bytes, over input.maxBytes {max}, is INPUT_TOO_LARGE, reason TOO_MANY_BYTES, field \"\""
            ));
        }
        let resolved = Request {
            operation: Some(operation.to_string()),
            ..Request::default()
        };
        out.extend(envelope_problems(catalog, envelope, Some(&resolved)));
        return out;
    }
    if let Some(given) = tool_arguments
        .get("arguments")
        .filter(|given| !given.is_object())
    {
        // `arguments` present and not an object (MCP binding 2.2.1): the whole call is refused, `received` the value unless it is null
        match error {
            Some(error)
                if error["code"] == "INPUT_INVALID"
                    && error["reason"] == "NOT_OBJECT"
                    && error["refused"] == true =>
            {
                let received_ok = if given.is_null() {
                    error.get("received").is_none()
                } else {
                    error
                        .get("received")
                        .is_some_and(|received| same(received, given))
                };
                if !received_ok {
                    out.push(
                        "NOT_OBJECT carries received, the value given, unless it is null"
                            .to_string(),
                    );
                }
                if error["field"] != "/arguments" {
                    out.push(
                        "NOT_OBJECT on an MCP tool call names the arguments member: field \"/arguments\""
                            .to_string(),
                    );
                }
            }
            _ => out.push(
                "an `arguments` that is not an object is INPUT_INVALID, reason NOT_OBJECT, refused"
                    .to_string(),
            ),
        }
        let resolved = Request {
            operation: Some(operation.to_string()),
            ..Request::default()
        };
        out.extend(envelope_problems(catalog, envelope, Some(&resolved)));
        return out;
    }
    out.extend(answer_problems(
        catalog,
        Some(document),
        envelope,
        &context,
        true,
    ));
    let streams = is_stream(document);
    if !notes.is_empty() && token.is_none() {
        out.push("progress notifications without a progressToken".to_string());
    }
    if let (Some(token), true) = (token, streams) {
        for (i, note) in notes.iter().enumerate() {
            let note_params = &note["params"];
            if note["method"] != "notifications/progress" || note_params["progressToken"] != *token
            {
                out.push(format!(
                    "notification {i} is notifications/progress for the caller's token"
                ));
            }
            if note_params["progress"] != json!(i + 1) {
                out.push(format!(
                    "notification {i}: progress is the event count, {}",
                    i + 1
                ));
            }
            if !note_params["message"].as_str().is_some_and(is_compact) {
                out.push(format!(
                    "notification {i}: message is the event's data as compact JSON"
                ));
            }
        }
    }
    // a monitor's wait MAY report progress with the caller's token, never going back (MCP binding 7.1)
    let waits = inner.get("wait") == Some(&Value::Bool(true))
        && catalog
            .operations
            .values()
            .any(|other| other["async"]["monitor"].as_str() == Some(operation));
    if waits && token.is_some() {
        let mut last = 0.0;
        for (i, note) in notes.iter().enumerate() {
            let progress = note["params"]["progress"].as_f64().unwrap_or(-1.0);
            if note["params"]["progressToken"] != *token.unwrap_or(&Value::Null) || progress < last
            {
                out.push(format!(
                    "notification {i} of a wait carries the caller's token and a progress that does not go back"
                ));
            }
            last = progress;
        }
    } else if !streams && !notes.is_empty() {
        out.push(
            "progress notifications on an operation that neither streams nor waits".to_string(),
        );
    }
    out
}

fn header_of<'h>(headers: &'h HashMap<String, String>, name: &str) -> Option<&'h str> {
    headers.get(name).map(String::as_str)
}

/// The step an exchange follows (`from`): `meta.next[next]` of the answer of exchange `exchange`, or its `error.hint`.
fn rendered_step<'a>(binding: &str, exchange: &Value, all: &'a [Value]) -> Option<&'a Value> {
    let from = exchange.get("from").filter(|from| from.is_object())?;
    let source = all.get(usize::try_from(from["exchange"].as_u64()?).ok()?)?;
    let response = &source["response"];
    let envelope = match binding {
        "cli" => list(&response["stdout"]).last()?,
        "mcp" => &response["result"]["structuredContent"],
        _ => &response["body"],
    };
    if !envelope.is_object() {
        return None;
    }
    let step = if is_true(&from["hint"]) {
        &envelope["error"]["hint"]
    } else {
        let index = from["next"]
            .as_u64()
            .map_or(0, |n| usize::try_from(n).unwrap_or(usize::MAX));
        envelope["meta"]["next"].get(index)?
    };
    (!step.is_null()).then_some(step)
}

/// The request a step renders to on `binding` (Table T9), in the form `request_of` reads an exchange's request. On MCP
/// the tool is the target operation's effect, read from `catalog`.
fn render_request(binding: &str, step: &Value, base: &str, catalog: &Catalog) -> Value {
    let Some(operation) = step["operation"].as_str() else {
        return if binding == "cli" {
            json!([])
        } else {
            Value::Null
        };
    };
    let arguments = step["arguments"].as_object().cloned().unwrap_or_default();
    let step = Step::new(operation, arguments);
    match binding {
        "cli" => json!(step.to_argv()),
        "mcp" => match catalog
            .operation(operation)
            .and_then(|op| op["effect"].as_str())
        {
            Some(effect) => {
                let effect = match effect {
                    "read" => crate::doc::Effect::Read,
                    "write" => crate::doc::Effect::Write,
                    _ => crate::doc::Effect::Destructive,
                };
                step.to_mcp(effect)
            }
            None => {
                json!({"name": "", "arguments": {"operation": operation, "arguments": step.arguments}})
            }
        },
        _ => {
            let request = step.to_http(base);
            json!({"method": request.method, "path": request.path, "body": request.body})
        }
    }
}

/// The request of an exchange in the form `render_request` gives.
fn request_of(binding: &str, exchange: &Value) -> Value {
    let request = &exchange["request"];
    match binding {
        "cli" => request["argv"].clone(),
        "mcp" => {
            let arguments = &request["params"]["arguments"];
            json!({"name": request["params"]["name"], "arguments": {
                "operation": arguments["operation"],
                "arguments": arguments.get("arguments").cloned().unwrap_or_else(|| json!({})),
            }})
        }
        _ => json!({
            "method": request["method"],
            "path": request["path"],
            "body": request.get("body").cloned().unwrap_or_else(|| json!({})),
        }),
    }
}

/// Whether an argv is the rendering of a step: the same words, an `--input=` word compared by its parsed JSON value (the
/// order of an object's members carries no meaning).
fn same_request(binding: &str, rendered: &Value, actual: &Value) -> bool {
    if binding != "cli" {
        return same(rendered, actual);
    }
    let (Value::Array(rendered), Value::Array(actual)) = (rendered, actual) else {
        return false;
    };
    rendered.len() == actual.len()
        && rendered.iter().zip(actual).all(|(a, b)| {
            let (Some(a), Some(b)) = (a.as_str(), b.as_str()) else {
                return false;
            };
            match (a.strip_prefix("--input="), b.strip_prefix("--input=")) {
                (Some(a), Some(b)) => match (
                    serde_json::from_str::<Value>(a),
                    serde_json::from_str::<Value>(b),
                ) {
                    (Ok(a), Ok(b)) => same(&a, &b),
                    _ => a == b,
                },
                _ => a == b,
            }
        })
}

/// The envelope of a scenario of the core equals the one the exchange records, on every binding (core 1.1: the same
/// answer on three transports).
fn scenario_problems(
    binding: &str,
    exchange: &Value,
    reference: &Reference,
    place: &str,
) -> Vec<String> {
    let name = text(&exchange["scenario"]);
    let stream = reference.streams.get(&*name);
    let single = reference.envelopes.get(&*name);
    if stream.is_none() && single.is_none() {
        return vec![format!("{place}: scenario {name} is no document of core/")];
    }
    let response = &exchange["response"];
    let differs = |what: &str| vec![format!("{place}: {what}")];
    match binding {
        "cli" => {
            let lines = list(&response["stdout"]);
            if let Some(stream) = stream {
                return if same(&Value::Array(lines.to_vec()), &Value::Array(stream.clone())) {
                    Vec::new()
                } else {
                    differs(&format!("stdout differs from core/{name}.ndjson"))
                };
            }
            let expected = Value::Array(single.cloned().into_iter().collect());
            if same(&Value::Array(lines.to_vec()), &expected) {
                Vec::new()
            } else {
                differs(&format!("the envelope differs from core/{name}.json"))
            }
        }
        "mcp" => {
            if let Some(stream) = stream {
                // A message is the event's data as compact JSON: compared by its parsed value, as member order carries no
                // meaning.
                let events: Vec<Value> = stream
                    .iter()
                    .filter(|line| line["type"] == "event")
                    .map(|line| line["data"].clone())
                    .collect();
                let messages: Vec<Value> = list(&exchange["notifications"])
                    .iter()
                    .map(|note| {
                        let message = &note["params"]["message"];
                        message
                            .as_str()
                            .and_then(|text| serde_json::from_str(text).ok())
                            .unwrap_or_else(|| message.clone())
                    })
                    .collect();
                if !messages.is_empty() && !same(&Value::Array(messages), &Value::Array(events)) {
                    return differs(&format!(
                        "the progress messages are not the events of core/{name}.ndjson"
                    ));
                }
            }
            let body = if response["result"].is_object() {
                &response["result"]["structuredContent"]
            } else {
                &response["error"]["data"]
            };
            if let Some(stream) = stream {
                let end = stream.last().map_or(&Value::Null, |line| &line["result"]);
                return if same(body, end) {
                    Vec::new()
                } else {
                    differs(&format!(
                        "the result differs from the end line of core/{name}.ndjson"
                    ))
                };
            }
            if single.is_some_and(|single| same(body, single)) {
                Vec::new()
            } else {
                differs(&format!("the envelope differs from core/{name}.json"))
            }
        }
        _ => {
            if let Some(stream) = stream {
                let events: Vec<Value> = sse_events(&text(&response["body"]))
                    .iter()
                    .map(|event| {
                        event
                            .data
                            .and_then(|data| serde_json::from_str(data).ok())
                            .unwrap_or(Value::Null)
                    })
                    .collect();
                return if same(&Value::Array(events), &Value::Array(stream.clone())) {
                    Vec::new()
                } else {
                    differs(&format!("the SSE events differ from core/{name}.ndjson"))
                };
            }
            if single.is_some_and(|single| same(&response["body"], single)) {
                Vec::new()
            } else {
                differs(&format!("the envelope differs from core/{name}.json"))
            }
        }
    }
}

/// The rules over one exchange file (a session of one binding): each request and response (Tables T1 to T11), the
/// rendering of every step a request follows (T9), and that an answer equals the document of the core it names. `file` is
/// the parsed file: `{binding, tool, base?, transport?, exchanges}`.
pub fn exchange_problems(reference: &Reference, file: &Value) -> Vec<String> {
    let exchanges = list(&file["exchanges"]);
    if !file["exchanges"].is_array() || !file["binding"].is_string() {
        return vec!["an exchange file has binding, tool and exchanges".to_string()];
    }
    let binding_name = text(&file["binding"]);
    let Some(binding) = Binding::parse(&binding_name) else {
        return vec![format!("binding {binding_name} is none of cli, http, mcp")];
    };
    let stdio = binding == Binding::Mcp && file["transport"] == "stdio";
    let catalog = reference.catalog.project(binding, stdio);
    let base = file["base"].as_str().unwrap_or_default();
    let mut out = Vec::new();
    let mut asked: HashMap<String, Value> = HashMap::new();
    let mut missing_401: Option<Value> = None;
    for (n, exchange) in exchanges.iter().enumerate() {
        let place = format!("exchange {n}");
        if let (Some(scenario), Binding::Cli, true) = (
            exchange["scenario"].as_str(),
            binding,
            exchange["request"]["argv"].is_array(),
        ) {
            // the flag form and `--input` give one answer: exchanges of one scenario ask for the same arguments
            let argv: Vec<String> = list(&exchange["request"]["argv"])
                .iter()
                .map(|w| text(w).into_owned())
                .collect();
            let parsed = parse_argv(&catalog, &argv);
            let key = json!([parsed.operation, parsed.arguments, parsed.batch]);
            if let Some(first) = asked.get(scenario) {
                if !same(first, &key) {
                    out.push(format!(
                        "{place}: the argv gives other arguments than an earlier exchange with the same answer"
                    ));
                }
            }
            asked.insert(scenario.to_string(), key);
        }
        if binding == Binding::Http
            && exchange["response"]["status"] == 401
            && exchange["response"]["body"]["error"]["code"] == "AUTHENTICATION_REQUIRED"
            && exchange["response"]["body"]["error"]["reason"] == "MISSING"
        {
            // the answers of steps 5 and 6 are one answer: a caller without a credential cannot tell which routes exist
            // (HTTP binding 4.3.3)
            let mut body = exchange["response"]["body"].clone();
            if let Some(meta) = body.get_mut("meta").and_then(Value::as_object_mut) {
                meta.retain(|name, _| !name.starts_with("x-"));
            }
            let answer = json!([
                exchange["response"]["status"],
                exchange["response"]["headers"],
                body
            ]);
            match &missing_401 {
                Some(first) if !same(first, &answer) => out.push(format!(
                    "{place}: the 401 MISSING answer differs from an earlier one of the session; a caller without a credential could tell which routes exist (HTTP binding 4.3.3)"
                )),
                Some(_) => {}
                None => missing_401 = Some(answer),
            }
        }
        let problems = match binding {
            Binding::Cli => cli_exchange(exchange, &catalog),
            Binding::Http => http_exchange(exchange, &catalog, base, &file["authentication"]),
            Binding::Mcp => mcp_exchange(exchange, &catalog),
        };
        out.extend(
            problems
                .into_iter()
                .map(|problem| format!("{place}: {problem}")),
        );
        let step = rendered_step(&binding_name, exchange, exchanges);
        if has(exchange, "from") && step.is_none() {
            out.push(format!("{place}: from names a step that does not exist"));
        }
        if let Some(step) = step.filter(|step| step.is_object()) {
            let rendered = render_request(&binding_name, step, base, &catalog);
            let actual = request_of(&binding_name, exchange);
            if !same_request(&binding_name, &rendered, &actual) {
                out.push(format!(
                    "{place}: the request is not the rendering of the step it follows (T9): expected {rendered}"
                ));
            }
        }
        if exchange["scenario"].as_str().is_some() {
            out.extend(scenario_problems(
                &binding_name,
                exchange,
                reference,
                &place,
            ));
        }
    }
    out
}
