//! The rules over one envelope in the context of its tool's catalog, and of the request it answers when that is known:
//! `meta.next` steps and hints, `error.field`, the registry, the output `data`, a preview and its commit, paging,
//! accepted work and its monitor, and the CLI batch report (core 5 to 11; Annex F4).

use serde_json::{json, Map, Value};

use super::catalog_rules::RETIRED_CODES;
use super::input::{addable_arguments, input_problems};
use super::json::{has, is_true, list, omit, pointer_get, pointer_tokens, same, text, texts};
use super::validator::describe;
use super::validator::{contract_rejection, named_rejection};
use super::Request;
use crate::catalog::{name_of_ref, path_segments, relaxed_schemas, Catalog};
use crate::condition::{condition_of, is_refusal, Condition};
use crate::schema::{def_problems, Shape};

/// Why a contract schema rejects `value`; an envelope, a stream line or a catalog answer is read through the branch its
/// own member selects, so the reason names the member at fault.
pub fn contract_problem(shape: Shape, value: &Value) -> Option<String> {
    let whole = contract_rejection(shape, value)?;
    let branch = match shape {
        Shape::Envelope => value["ok"].as_bool().and_then(|ok| {
            def_problems(shape, if ok { "success" } else { "failure" }, value)
                .and_then(describe)
                .map(|why| format!("envelope: {why}"))
        }),
        Shape::StreamLine => value["type"].as_str().and_then(|kind| {
            def_problems(shape, kind, value)
                .and_then(describe)
                .map(|why| format!("stream-line: {why}"))
        }),
        Shape::Catalog => value["data"]["kind"].as_str().and_then(|kind| {
            def_problems(shape, kind, &value["data"])
                .and_then(describe)
                .map(|why| format!("catalog: /data {why}"))
        }),
        _ => None,
    };
    Some(branch.unwrap_or_else(|| format!("{}: {whole}", shape.stem())))
}

/// A step `{operation, arguments}` of `meta.next` (core 11.1): its operation is in the catalog and its arguments are a
/// complete input document of it.
fn step_problems(catalog: &Catalog, step: &Value, place: &str) -> Vec<String> {
    let Some(operation) = catalog.operation(&text(&step["operation"])) else {
        return vec![format!(
            "{place}: {} is not an operation of the catalog",
            text(&step["operation"])
        )];
    };
    let arguments = if step["arguments"].is_object() {
        &step["arguments"]
    } else {
        &json!({})
    };
    input_problems(catalog, operation, arguments, &[])
        .into_iter()
        .map(|why| {
            format!(
                "{place}: the arguments do not validate against {}: {why}",
                text(&step["operation"])
            )
        })
        .collect()
}

/// A hint (core 11.2): its operation is in the catalog, `missing` names declared arguments the hint does not give, and
/// the rest is a complete input document once `missing` is supplied.
fn hint_problems(catalog: &Catalog, hint: &Value, place: &str) -> Vec<String> {
    if !has(hint, "operation") {
        return Vec::new();
    }
    let id = text(&hint["operation"]);
    let Some(operation) = catalog.operation(&id) else {
        return vec![format!(
            "{place}: the hint's operation {id} is not in the catalog"
        )];
    };
    let mut out = Vec::new();
    let arguments = if hint["arguments"].is_object() {
        &hint["arguments"]
    } else {
        &json!({})
    };
    let missing = texts(&hint["missing"]);
    let full = catalog.full_arguments(operation);
    let names: Vec<String> = full.iter().map(|a| text(&a["name"]).into_owned()).collect();
    for name in &missing {
        if !names.contains(name) {
            out.push(format!(
                "{place}: missing names {name}, which is no argument of {id}"
            ));
        }
        if has(arguments, name) {
            out.push(format!("{place}: {name} is both given and missing"));
        }
    }
    out.extend(
        input_problems(catalog, operation, arguments, &missing)
            .into_iter()
            .map(|why| {
                format!(
                    "{place}: the hint's arguments do not validate against {id} once missing is supplied: {why}"
                )
            }),
    );
    for argument in &full {
        let name = text(&argument["name"]);
        if is_true(&argument["required"])
            && !has(arguments, &name)
            && !missing.iter().any(|m| *m == *name)
        {
            out.push(format!(
                "{place}: required {name} is neither given nor in missing"
            ));
        }
    }
    out
}

/// The RFC 6901 pointer of an error resolves in the request's input document (a missing argument names a declared one).
fn field_problems(
    catalog: &Catalog,
    error: &Value,
    operation: Option<&str>,
    request: Option<&Request>,
    place: &str,
) -> Vec<String> {
    let Some(field) = error["field"].as_str() else {
        return Vec::new();
    };
    if error["reason"] == "WRONG_TOOL" {
        // a pointer into the MCP tool's own arguments, not the operation's input document (MCP binding 2.1.3)
        return if field == "/operation" {
            Vec::new()
        } else {
            vec![format!(
                "{place}: WRONG_TOOL names the operation member of the tool arguments: field \"/operation\""
            )]
        };
    }
    let declared: Vec<Value> = operation
        .and_then(|id| catalog.operation(id))
        .map_or_else(Vec::new, |op| catalog.full_arguments(op));
    let names: Vec<String> = declared
        .iter()
        .map(|a| text(&a["name"]).into_owned())
        .collect();
    let tokens = pointer_tokens(field);
    let reason = text(&error["reason"]);
    if reason == "NOT_OBJECT" && operation.is_some() && catalog.tree["binding"] == "mcp" {
        // the `arguments` member of an MCP tool call (MCP binding 2.2.1)
        return if field == "/arguments" {
            Vec::new()
        } else {
            vec![format!(
                "{place}: NOT_OBJECT on an MCP tool call names the arguments member: field \"/arguments\""
            )]
        };
    }
    let frame = [
        "SYNTAX",
        "NOT_JSON",
        "NOT_OBJECT",
        "EMPTY",
        "UNREADABLE",
        "STDIN_TTY",
        "BATCH_UNSUPPORTED",
    ]
    .contains(&&*reason);
    if field.is_empty() {
        return Vec::new();
    }
    if frame {
        return vec![format!(
            "{place}: a framing failure names the document as a whole (\"\")"
        )];
    }
    if let Some(request) = request {
        let document = match &request.batch {
            Some(items) => Value::Array(items.clone()),
            None => Value::Object(request.arguments.clone()),
        };
        let inner: &[String] = match &request.batch {
            Some(_) => tokens.get(1..).unwrap_or_default(),
            None => &tokens,
        };
        // The document the pointer's argument belongs to: the batch item it indexes, or the whole document.
        let base = match &request.batch {
            Some(items) => tokens
                .first()
                .and_then(|index| index.parse::<usize>().ok())
                .and_then(|index| items.get(index))
                .cloned()
                .unwrap_or_else(|| json!({})),
            None => Value::Object(request.arguments.clone()),
        };
        if reason == "MISSING_ARGUMENT" {
            if inner.len() != 1 || !names.contains(&inner[0]) || has(&base, &inner[0]) {
                return vec![format!(
                    "{place}: field {field} must name a declared argument the document lacks"
                )];
            }
            return Vec::new();
        }
        if pointer_get(&document, field).is_none() {
            // A constraint's refusal may name an argument the caller can add to satisfy it (core 12.5.3).
            let addable = inner.len() == 1
                && names.contains(&inner[0])
                && operation
                    .and_then(|id| catalog.operation(id))
                    .is_some_and(|op| {
                        addable_arguments(op, &declared, &base, error).contains(&inner[0])
                    });
            if addable {
                return Vec::new();
            }
            return vec![format!(
                "{place}: field {field} does not resolve in the input document"
            )];
        }
        return Vec::new();
    }
    if reason == "UNKNOWN_ARGUMENT" {
        return Vec::new();
    }
    if let Some(first) = tokens.first() {
        if !names.is_empty() && !names.contains(first) {
            return vec![format!(
                "{place}: field {field} names {first}, which is no argument of {}",
                operation.unwrap_or("undefined")
            )];
        }
    }
    Vec::new()
}

/// Whether a record is covered by the selected paths (Annex F4, simplified): no member outside the kept paths, every
/// kept path present.
fn projection_problems(
    output: &Value,
    data: &Value,
    fields_meta: &[String],
    place: &str,
) -> Vec<String> {
    let fields = &output["fields"];
    if !fields.is_object() {
        return vec![format!(
            "{place}: meta.fields on an operation whose output declares no fields"
        )];
    }
    let mut allowed = texts(&fields["paths"]);
    allowed.extend(texts(&fields["keep"]));
    let mut problems = Vec::new();
    for path in fields_meta {
        if !allowed.contains(path) {
            problems.push(format!(
                "{place}: meta.fields lists {path}, which the output does not declare"
            ));
        }
    }
    for kept in texts(&fields["keep"]) {
        if !fields_meta.contains(&kept) {
            problems.push(format!(
                "{place}: the kept path {kept} is missing from meta.fields"
            ));
        }
    }
    let Some(found) = pointer_get(data, &text(&fields["records"])) else {
        return problems;
    };
    let records: &[Value] = match found {
        Value::Array(items) => items,
        single => std::slice::from_ref(single),
    };
    let tops: Vec<Option<String>> = fields_meta
        .iter()
        .map(|path| {
            path_segments(path)
                .and_then(|segments| segments.into_iter().next())
                .map(|segment| segment.key)
        })
        .collect();
    for (i, record) in records.iter().enumerate() {
        let Some(members) = record.as_object() else {
            continue;
        };
        for key in members.keys() {
            if !tops.iter().any(|top| top.as_deref() == Some(key)) {
                problems.push(format!(
                    "{place}: record {i} holds {key}, which no selected path covers (Annex F4)"
                ));
            }
        }
        for path in fields_meta {
            let mut current = record;
            for segment in path_segments(path).unwrap_or_default() {
                let Some(members) = current.as_object() else {
                    break;
                };
                let Some(next) = members.get(&segment.key) else {
                    problems.push(format!("{place}: record {i} lacks {path}"));
                    break;
                };
                current = next;
                if segment.array {
                    break;
                }
            }
        }
    }
    problems
}

/// The output `data` follows: the one `meta.output` names, or the operation's only one.
pub(crate) fn output_of<'o>(operation: &'o Value, meta: &Value) -> Option<&'o Value> {
    let outputs: Vec<&Value> = list(&operation["outputs"])
        .iter()
        .filter(|output| output.is_object() && !is_true(&output["batch"]))
        .collect();
    if let Some(name) = meta["output"].as_str() {
        return outputs
            .into_iter()
            .find(|output| name_of_ref(&text(&output["schemaRef"])) == name);
    }
    (outputs.len() == 1).then(|| outputs[0])
}

/// All the rules over one envelope in the context of its tool's catalog, and of the request it answers when that is
/// known (core 5 to 11): one line per problem, empty when the envelope is right. The first line is the contract's own
/// reason when the envelope breaks `envelope.schema.json`; nothing else is judged then.
pub fn envelope_problems(
    catalog: &Catalog,
    envelope: &Value,
    request: Option<&Request>,
) -> Vec<String> {
    if let Some(why) = contract_problem(Shape::Envelope, envelope) {
        return vec![why];
    }
    let meta = &envelope["meta"];
    let mut out = Vec::new();
    let error = envelope.get("error").filter(|error| error.is_object());
    if let Some(error) = error {
        if RETIRED_CODES.contains(&&*text(&error["code"])) {
            return vec![format!(
                "error.code {} is a code name of atip/1 and no atip/2 code (core: errors)",
                text(&error["code"])
            )];
        }
    }
    let operation_id = meta["operation"].as_str();
    let operation = operation_id.and_then(|id| catalog.operation(id));
    if meta["tool"] != *catalog.tool {
        out.push(format!(
            "meta.tool {} is not {}",
            text(&meta["tool"]),
            catalog.tool
        ));
    }
    if meta["toolVersion"] != *catalog.tool_version {
        out.push(format!(
            "meta.toolVersion {} is not {}",
            text(&meta["toolVersion"]),
            catalog.tool_version
        ));
    }
    let code = error.map(|error| text(&error["code"]).into_owned());
    if let (Some(id), None) = (operation_id, operation) {
        // a group id is what OPERATION_REQUIRED resolved before it refused (core 5.6)
        if !(code.as_deref() == Some("OPERATION_REQUIRED") && catalog.groups.contains_key(id)) {
            out.push(format!(
                "meta.operation {id} is not an operation of the catalog"
            ));
        }
    }
    let unresolved = [
        "OPERATION_NOT_FOUND",
        "OPERATION_REQUIRED",
        "AUTHENTICATION_REQUIRED",
        "INPUT_TOO_LARGE",
        "INTERNAL",
        "INPUT_INVALID",
    ];
    if operation_id.is_none()
        && !code
            .as_deref()
            .is_some_and(|code| unresolved.contains(&code))
    {
        out.push("meta.operation is absent although an operation resolved".to_string());
    }
    if let (Some(id), Some(code)) = (operation_id, code.as_deref()) {
        if id != "schema" && code == "OPERATION_NOT_FOUND" {
            out.push(format!(
                "OPERATION_NOT_FOUND names no operation, yet meta.operation is {id}"
            ));
        }
        if operation.is_some() && code == "OPERATION_REQUIRED" {
            out.push(format!(
                "OPERATION_REQUIRED names a group or nothing, yet meta.operation is the operation {id}"
            ));
        }
    }
    if code.as_deref() == Some("AUTHENTICATION_REQUIRED") {
        if let Some(id) = operation_id {
            out.push(format!(
                "AUTHENTICATION_REQUIRED tells a caller without a credential nothing about the route, yet meta.operation is {id} (core 5.6)"
            ));
        }
    }
    if code.as_deref() == Some("OPERATION_REQUIRED") {
        // the route resolved to the group the request named: its id, and none at the bare root (core 5.6)
        let named = match request {
            Some(request) => request.attempted.clone(),
            None => group_of(catalog, error.and_then(|error| error.get("expected"))),
        };
        if let Some(named) = named {
            let want = catalog
                .groups
                .contains_key(&named)
                .then_some(named.as_str());
            if operation_id != want {
                out.push(match want {
                    None => format!(
                        "OPERATION_REQUIRED at the root names no group, yet meta.operation is {} (core 5.6)",
                        operation_id.unwrap_or("absent")
                    ),
                    Some(group) => format!(
                        "OPERATION_REQUIRED names the group {group}, so meta.operation is {group}, not {} (core 5.6)",
                        operation_id.unwrap_or("absent")
                    ),
                });
            }
        }
    }
    // once the request resolved to an operation, every answer carries it (core 5.6)
    if let Some(wanted) = request
        .and_then(|request| request.operation.as_deref())
        .filter(|id| catalog.operations.contains_key(*id))
    {
        if operation_id != Some(wanted) {
            out.push(format!(
                "meta.operation is {}, but the request resolved to {wanted} (core 5.6)",
                operation_id.unwrap_or("absent")
            ));
        }
    }

    for (i, step) in list(&meta["next"]).iter().enumerate() {
        out.extend(step_problems(catalog, step, &format!("meta.next[{i}]")));
        if has(step, "missing") {
            out.push(format!(
                "meta.next[{i}] carries missing: a step with missing is a hint, never a next step"
            ));
        }
    }

    if let (Some(error), Some(code)) = (error, code.as_deref()) {
        error_problems(
            catalog,
            envelope,
            error,
            code,
            operation_id,
            request,
            &mut out,
        );
    }

    for warning in list(&meta["warnings"]).iter().filter(|w| w.is_object()) {
        if !catalog
            .warnings
            .iter()
            .any(|known| known["code"] == warning["code"])
        {
            out.push(format!(
                "warning {} is not in the warning registry",
                text(&warning["code"])
            ));
        }
    }

    if let Some(operation) = operation {
        out.extend(data_problems(catalog, operation, envelope, request));
        out.extend(preview_problems(operation, envelope, request));
        out.extend(page_problems(operation, envelope, request));
        out.extend(work_problems(catalog, operation, envelope, request));
    }
    out
}

/// The rules over the `error` of a failure: the registry row, `refused`, `data`, `expected`, `details`, hints and
/// `field` (core 6, 11.2).
fn error_problems(
    catalog: &Catalog,
    envelope: &Value,
    error: &Value,
    code: &str,
    operation_id: Option<&str>,
    request: Option<&Request>,
    out: &mut Vec<String>,
) {
    let meta = &envelope["meta"];
    let reasons_of = |entry: &Value| list(&entry["reasons"]).to_vec();
    match catalog.error_entry(code) {
        None => out.push(format!("error.code {code} is not in the registry")),
        Some(entry) => {
            if entry["refused"] != error["refused"] {
                out.push(format!(
                    "error.refused {} differs from the registry's {} for {code}",
                    text(&error["refused"]),
                    text(&entry["refused"])
                ));
            }
            if entry["retryable"] != error["retryable"] {
                out.push(format!(
                    "error.retryable {} differs from the registry's {} for {code}",
                    text(&error["retryable"]),
                    text(&entry["retryable"])
                ));
            }
            if has(error, "reason")
                && !reasons_of(entry)
                    .iter()
                    .any(|r| r["reason"] == error["reason"])
            {
                out.push(format!(
                    "error.reason {} is not registered under {code}",
                    text(&error["reason"])
                ));
            }
        }
    }
    if let Some(expected) = is_refusal(code) {
        if error["refused"] != expected {
            out.push(format!(
                "error.refused {} contradicts the condition of {code} ({})",
                text(&error["refused"]),
                if expected {
                    "a refusal"
                } else {
                    "not a refusal"
                }
            ));
        }
    }
    let refused = is_true(&error["refused"]);
    if refused && has(envelope, "data") {
        out.push("a refusal carries no data".to_string());
    }
    if code == "BATCH_INCOMPLETE" && !envelope["data"]["items"].is_array() {
        out.push("BATCH_INCOMPLETE carries the batch report in data".to_string());
    }
    if code == "OPERATION_NOT_FOUND" || code == "OPERATION_REQUIRED" {
        for expected in list(&error["expected"]) {
            let known = catalog.operations.contains_key(&*text(expected))
                || catalog.groups.contains_key(&*text(expected))
                || (catalog.binding() == "mcp"
                    && crate::mcp::tool_effect(&text(expected)).is_some());
            if !known {
                out.push(format!(
                    "error.expected lists {}, which the catalog does not have",
                    text(expected)
                ));
            }
        }
        if code == "OPERATION_REQUIRED" && !has(error, "expected") {
            out.push("OPERATION_REQUIRED carries expected".to_string());
        }
        // the ids valid where the caller stopped: the children of the deepest group, or the root entries (core 4.1.2)
        let named = request.and_then(|request| {
            if request.operation.as_deref() == Some("schema") && code == "OPERATION_NOT_FOUND" {
                request.arguments.get("operation").and_then(Value::as_str)
            } else {
                request.attempted.as_deref()
            }
        });
        if let (Some(named), true) = (named, has(error, "expected")) {
            let want: Vec<&str> = if code == "OPERATION_REQUIRED" {
                catalog.children_of(named)
            } else {
                catalog.expected_at(named)
            };
            if !same(&error["expected"], &Value::from(want.clone())) {
                out.push(format!(
                    "error.expected {} is not what is valid at {named:?}: {want:?} (core 4.1.2)",
                    error["expected"]
                ));
            }
        }
    }
    if refused && has(meta, "work") {
        out.push("a refusal carries no meta.work".to_string());
    }
    for (i, detail) in list(&error["details"]).iter().enumerate() {
        if !detail.is_object() {
            continue;
        }
        match catalog.error_entry(&text(&detail["code"])) {
            None => out.push(format!(
                "error.details[{i}].code {} is not in the registry",
                text(&detail["code"])
            )),
            Some(entry) => {
                if has(detail, "reason")
                    && !reasons_of(entry)
                        .iter()
                        .any(|r| r["reason"] == detail["reason"])
                {
                    out.push(format!(
                        "error.details[{i}].reason {} is not registered under {}",
                        text(&detail["reason"]),
                        text(&detail["code"])
                    ));
                }
            }
        }
        if detail["hint"].is_object() {
            out.extend(hint_problems(
                catalog,
                &detail["hint"],
                &format!("error.details[{i}].hint"),
            ));
        }
        out.extend(field_problems(
            catalog,
            detail,
            operation_id,
            request,
            &format!("error.details[{i}]"),
        ));
    }
    if error["hint"].is_object() && error["reason"] == "WRONG_TOOL" {
        // a reroute of arguments the tool never read: only its operation is judged (core 11.2, MCP binding 2.1.3)
        let id = text(&error["hint"]["operation"]);
        if catalog.operation(&id).is_none() {
            out.push(format!(
                "error.hint: the hint's operation {id} is not in the catalog"
            ));
        }
    } else if error["hint"].is_object() {
        out.extend(hint_problems(catalog, &error["hint"], "error.hint"));
    }
    out.extend(field_problems(
        catalog,
        error,
        operation_id,
        request,
        "error",
    ));
}

fn data_problems(
    catalog: &Catalog,
    operation: &Value,
    envelope: &Value,
    request: Option<&Request>,
) -> Vec<String> {
    let meta = &envelope["meta"];
    let ok = is_true(&envelope["ok"]);
    let id = text(&meta["operation"]);
    let Some(answer) = catalog.schemas.get(&*id) else {
        return vec![format!("{id}: no schemas answer")];
    };
    if ok && operation["operation"] == "schema" {
        return Vec::new();
    }
    let data = envelope.get("data");
    let is_batch = data.is_some_and(|data| data["items"].is_array())
        && list(&operation["outputs"])
            .iter()
            .any(|o| is_true(&o["batch"]));
    if is_batch {
        return batch_problems(catalog, operation, envelope, request);
    }
    let Some(data) = data else {
        return Vec::new();
    };
    let mut out = Vec::new();
    let Some(output) = output_of(operation, meta) else {
        let plain = list(&operation["outputs"])
            .iter()
            .filter(|o| o.is_object() && !is_true(&o["batch"]))
            .count();
        if plain > 1 {
            out.push(
                "meta.output names none of the operation's outputs (more than one is declared)"
                    .to_string(),
            );
        } else if has(meta, "output") {
            out.push(format!(
                "meta.output {} names none of the operation's outputs",
                text(&meta["output"])
            ));
        }
        return out;
    };
    let fields_meta = meta["fields"].as_array();
    let schemas: Map<String, Value> = if fields_meta.is_some() {
        relaxed_schemas(operation, answer)
    } else {
        answer["schemas"].as_object().cloned().unwrap_or_default()
    };
    let schema_ref = text(&output["schemaRef"]);
    let why = named_rejection(&schemas, name_of_ref(&schema_ref), data);
    if let Some(why) = why {
        let tolerated = !ok && envelope["error"]["refused"] == false;
        if !tolerated {
            out.push(format!("data does not follow {schema_ref}: {why}"));
        }
    }
    if let Some(fields) = fields_meta {
        let fields: Vec<String> = fields.iter().map(|f| text(f).into_owned()).collect();
        out.extend(projection_problems(output, data, &fields, "meta.fields"));
    }
    out
}

/// Core: preview and commit (core 8).
fn preview_problems(operation: &Value, envelope: &Value, request: Option<&Request>) -> Vec<String> {
    let meta = &envelope["meta"];
    let mut out = Vec::new();
    let next = list(&meta["next"]);
    let args = request.map(|request| Value::Object(request.arguments.clone()));
    if is_true(&envelope["ok"]) && operation["effect"] == "destructive" {
        let data = &envelope["data"];
        let Some(committed) = data["committed"].as_bool() else {
            return vec!["a destructive operation reports data.committed".to_string()];
        };
        if committed {
            if args.as_ref().is_some_and(|args| !is_true(&args["commit"])) {
                out.push("committed: true answers a request without commit".to_string());
            }
        } else {
            if !data["planDigest"].is_string() {
                out.push("a preview answers data.planDigest".to_string());
            }
            if !data["effects"].is_array() {
                out.push("a preview answers data.effects".to_string());
            }
            let Some(step) = next.first() else {
                out.push("a preview's meta.next leads with the commit step".to_string());
                return out;
            };
            let step_args = &step["arguments"];
            if step["operation"] != meta["operation"]
                || step_args["commit"] != true
                || step_args["planDigest"] != data["planDigest"]
            {
                out.push("a preview's meta.next[0] is its operation with commit: true and the planDigest".to_string());
            }
            if let Some(args) = &args {
                let own = omit(step_args, &["commit", "planDigest"]);
                if !same(&own, &omit(args, &["commit", "planDigest"])) {
                    out.push("a preview's commit step repeats the request's arguments".to_string());
                }
                if is_true(&args["commit"]) {
                    out.push("a request with commit is not a preview".to_string());
                }
            }
        }
    }
    if !is_true(&envelope["ok"]) && envelope["error"]["code"] == "PLAN_STALE" {
        match next.first() {
            None => out.push("PLAN_STALE's meta.next leads with the preview".to_string()),
            Some(step) => {
                let step_args = &step["arguments"];
                if step["operation"] != meta["operation"]
                    || has(step_args, "commit")
                    || has(step_args, "planDigest")
                {
                    out.push("PLAN_STALE's meta.next[0] is the preview: the operation without commit and planDigest".to_string());
                }
                if let Some(args) = &args {
                    let own = if step_args.is_object() {
                        step_args.clone()
                    } else {
                        Value::Null
                    };
                    if !same(&own, &omit(args, &["commit", "planDigest"])) {
                        out.push(
                            "PLAN_STALE's preview step repeats the request's other arguments"
                                .to_string(),
                        );
                    }
                }
            }
        }
    }
    out
}

/// Core: paging. `nextCursor` is present exactly when `meta.next` holds the same step with `cursor` (core 9).
fn page_problems(operation: &Value, envelope: &Value, request: Option<&Request>) -> Vec<String> {
    let meta = &envelope["meta"];
    let page = &meta["page"];
    if !page.is_object() {
        return Vec::new();
    }
    let mut out = Vec::new();
    let cursor_steps: Vec<&Value> = list(&meta["next"])
        .iter()
        .filter(|step| has(&step["arguments"], "cursor") && step["arguments"].is_object())
        .collect();
    if let Some(next_cursor) = page["nextCursor"].as_str() {
        let step = cursor_steps.iter().find(|step| {
            step["operation"] == meta["operation"] && step["arguments"]["cursor"] == next_cursor
        });
        match (step, request) {
            (None, _) => out.push("meta.page.nextCursor is present, but meta.next holds no step of this operation with that cursor".to_string()),
            (Some(step), Some(request)) => {
                let mut expected = request.arguments.clone();
                expected.insert("cursor".to_string(), Value::String(next_cursor.to_string()));
                if !same(&step["arguments"], &Value::Object(expected)) {
                    out.push("the next-page step is the request's arguments plus cursor".to_string());
                }
            }
            _ => {}
        }
    } else if !cursor_steps.is_empty() {
        out.push("meta.next holds a step with cursor, but meta.page has no nextCursor".to_string());
    }
    let records = output_of(operation, meta)
        .filter(|output| output["fields"].is_object())
        .and_then(|output| pointer_get(&envelope["data"], &text(&output["fields"]["records"])));
    if let Some(Value::Array(records)) = records {
        if page["returned"] != records.len() {
            out.push(format!(
                "meta.page.returned {} is not the number of records, {}",
                text(&page["returned"]),
                records.len()
            ));
        }
    }
    out
}

/// Core: accepted work and its monitor (core 10, the table of 5.2.9).
fn work_problems(
    catalog: &Catalog,
    operation: &Value,
    envelope: &Value,
    request: Option<&Request>,
) -> Vec<String> {
    let meta = &envelope["meta"];
    let work = Some(&meta["work"]).filter(|work| work.is_object());
    let ok = is_true(&envelope["ok"]);
    let mut out = Vec::new();
    let id = &operation["operation"];
    let is_monitor = catalog
        .operations
        .values()
        .any(|other| other["async"].is_object() && other["async"]["monitor"] == *id);
    let refused = is_true(&envelope["error"]["refused"]);
    let first_step = list(&meta["next"]).first();
    if operation["async"].is_object() && ok {
        if work.is_none_or(|work| work["state"] != "working") {
            out.push(
                "an accepted answer carries meta.work with state working, never done".to_string(),
            );
        }
        let monitor = &operation["async"]["monitor"];
        let arguments = first_step.map(|step| &step["arguments"]);
        if !first_step.is_some_and(|step| step["operation"] == *monitor)
            || !arguments.is_some_and(|a| a["wait"] == true)
        {
            out.push(
                "an accepted answer's meta.next[0] is the monitor step with wait: true".to_string(),
            );
        } else if let (Some(work), Some(arguments)) = (work, arguments) {
            if let Some(target) = catalog.operation(&text(monitor)) {
                let required: Vec<Value> = catalog
                    .full_arguments(target)
                    .into_iter()
                    .filter(|a| is_true(&a["required"]))
                    .collect();
                if required.len() == 1 && arguments[&*text(&required[0]["name"])] != work["id"] {
                    out.push("the monitor step names the work id".to_string());
                }
            }
        }
    }
    if is_monitor {
        if !refused && work.is_none() {
            out.push("every answer of a monitor carries meta.work".to_string());
        }
        if refused && work.is_some() {
            out.push("a refused monitor call carries no meta.work".to_string());
        }
        if let Some(work) = work {
            let waiting =
                request.map(|request| request.arguments.get("wait") == Some(&Value::Bool(true)));
            let code = envelope["error"]["code"].as_str();
            let condition = code.and_then(condition_of);
            let state = work["state"].as_str().unwrap_or_default();
            if ok {
                if waiting == Some(true) && state != "done" {
                    out.push("a successful wait ends with state done".to_string());
                }
                if state == "done" && !has(envelope, "data") {
                    out.push("a done answer's data is the work's report".to_string());
                }
            } else {
                if state == "done" {
                    out.push("a failed answer never reports state done".to_string());
                }
                if state == "working" && condition != Some(Condition::Timeout) {
                    out.push(
                        "a wait that ends with state working is the tool's TIMEOUT code"
                            .to_string(),
                    );
                }
                if condition == Some(Condition::Timeout) {
                    if state != "working" {
                        out.push("a TIMEOUT answer keeps state working".to_string());
                    }
                    if envelope["error"]["retryable"] != true {
                        out.push("a TIMEOUT is retryable".to_string());
                    }
                    if !first_step.is_some_and(|step| {
                        step["operation"] == *id && step["arguments"]["wait"] == true
                    }) {
                        out.push("a TIMEOUT's meta.next[0] is the same wait".to_string());
                    }
                }
                if matches!(state, "failed" | "cancelled")
                    && !matches!(condition, Some(Condition::Failed | Condition::Incomplete))
                {
                    out.push(
                        "a wait that ends with failed or cancelled is a FAILED or INCOMPLETE code"
                            .to_string(),
                    );
                }
                if waiting == Some(false) && !refused {
                    out.push("a monitor without wait succeeds in every state".to_string());
                }
            }
        }
    } else if work.is_some() && !operation["async"].is_object() {
        out.push(
            "meta.work on an operation that is neither accepted work nor a monitor".to_string(),
        );
    }
    out
}

/// CLI batches: the report's shape, order and its relation to the error (CLI binding 4.3).
fn batch_problems(
    catalog: &Catalog,
    operation: &Value,
    envelope: &Value,
    request: Option<&Request>,
) -> Vec<String> {
    let data = &envelope["data"];
    if let Some(why) = contract_rejection(Shape::BatchReport, data) {
        return vec![format!("batch-report: {why}")];
    }
    let mut out = Vec::new();
    let items = list(&data["items"]);
    for (i, item) in items.iter().enumerate() {
        if item["index"] != i {
            out.push(format!("item {i} has index {}", text(&item["index"])));
        }
    }
    let rank = |item: &Value| match item["status"].as_str() {
        Some("written" | "unchanged") => 0,
        Some("failed") => 1,
        _ => 2,
    };
    if items.windows(2).any(|pair| rank(&pair[1]) < rank(&pair[0])) {
        out.push(
            "items are written or unchanged, then at most one failed, then skipped".to_string(),
        );
    }
    let failed: Vec<&Value> = items
        .iter()
        .filter(|item| item["status"] == "failed")
        .collect();
    if failed.len() > 1 {
        out.push("at most one item failed".to_string());
    }
    if let Some(batch) = request.and_then(|request| request.batch.as_ref()) {
        if items.len() != batch.len() {
            out.push(format!(
                "the report has {} items for {} submitted",
                items.len(),
                batch.len()
            ));
        }
    }
    let single = list(&operation["outputs"])
        .iter()
        .find(|output| output.is_object() && !is_true(&output["batch"]));
    let answer = catalog.schemas.get(&*text(&operation["operation"]));
    for item in items {
        let index = text(&item["index"]);
        if item["error"].is_object() {
            let error = &item["error"];
            match catalog.error_entry(&text(&error["code"])) {
                None => out.push(format!(
                    "item {index}: {} is not in the registry",
                    text(&error["code"])
                )),
                Some(entry) => {
                    if entry["refused"] != error["refused"]
                        || entry["retryable"] != error["retryable"]
                    {
                        out.push(format!(
                            "item {index}: refused or retryable differs from the registry"
                        ));
                    }
                }
            }
            if is_true(&error["refused"])
                && has(error, "code")
                && is_refusal(&text(&error["code"])) == Some(false)
            {
                out.push(format!("item {index}: refused contradicts the condition"));
            }
        }
        if let (Some(data), Some(single), Some(answer)) = (item.get("data"), single, answer) {
            let schemas = answer["schemas"].as_object().cloned().unwrap_or_default();
            let schema_ref = text(&single["schemaRef"]);
            if let Some(why) = named_rejection(&schemas, name_of_ref(&schema_ref), data) {
                out.push(format!(
                    "item {index}: data does not follow {schema_ref}: {why}"
                ));
            }
        }
    }
    let error = envelope.get("error").filter(|error| error.is_object());
    if failed.len() == 1 {
        let right = error.is_some_and(|error| {
            error["code"] == "BATCH_INCOMPLETE"
                && *text(&error["field"]) == *format!("/{}", text(&failed[0]["index"]))
                && error["refused"] == false
        });
        if !right {
            out.push(
                "a failed item means BATCH_INCOMPLETE, refused false, field /<index>".to_string(),
            );
        }
    }
    let ok = is_true(&envelope["ok"]);
    if failed.is_empty() && !ok {
        out.push("a batch with no failed item is a success".to_string());
    }
    if failed.is_empty() && ok && items.iter().any(|item| item["status"] == "skipped") {
        out.push("a skipped item follows a failed one".to_string());
    }
    out
}

/// The group (`""` the root) whose children `expected` lists; `None` when it lists no group's children.
fn group_of(catalog: &Catalog, expected: Option<&Value>) -> Option<String> {
    let expected = expected?.as_array()?;
    std::iter::once("")
        .chain(catalog.groups.keys().map(String::as_str))
        .find(|group| {
            let children = catalog.children_of(group);
            children.len() == expected.len()
                && children
                    .iter()
                    .zip(expected)
                    .all(|(child, item)| item.as_str() == Some(*child))
        })
        .map(str::to_string)
}
