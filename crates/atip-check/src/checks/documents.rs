//! The checks of every document the run saw (core 5, 6; CLI binding 4, 6), and the document rules of `atip::check`
//! (core 5 to 11) given to the checks that own them.

use std::collections::BTreeSet;

use serde_json::Value;

use atip::schema::Shape;

use super::{Ctx, Known};
use crate::driver::Answer;
use crate::exec::Exit;
use crate::fixture::Registry;
use crate::report::Detail;

/// Runs the checks of this module over every answer of the run.
pub fn run(ctx: &mut Ctx<'_>) {
    let answers = ctx.answers.clone();
    for answer in &answers {
        // The runs of `L0.no-env-switch` under a changed environment or on a terminal are judged by it alone.
        if is_variation(answer) {
            continue;
        }
        let json = answer.cli().call.json_mode();
        if json {
            envelope(ctx, answer);
            compact(ctx, answer);
            one_document(ctx, answer);
            stderr(ctx, answer);
        }
        outcome(ctx, answer);
        error_class(ctx, answer);
        registered(ctx, answer);
        if ctx.runs("L0.refusal-effects") {
            refusal_effects(ctx, answer);
        }
        if ctx.runs("L1.answers") {
            rules(ctx, answer);
        }
    }
    registry(ctx);
    if ctx.known.errors.is_none() && answers.iter().any(|answer| answer.code().is_some()) {
        ctx.unprovided(
            "L0.error-class",
            Detail::new(
                "missing-fixture-entry",
                "the tool answers no schema errors registry and the fixture lists none",
            ),
        );
    }
    if ctx.runs("L1.output-data") && !ctx.was_judged("L1.output-data") {
        ctx.unprovided(
            "L1.output-data",
            Detail::new(
                "missing-fixture-entry",
                "no request of an operation other than schema succeeded with data",
            ),
        );
    }
}

/// Whether `answer` is a run of `L0.no-env-switch` under one of its variables or with stdout on a terminal.
fn is_variation(answer: &Answer) -> bool {
    let call = &answer.cli().call;
    call.pty
        || call.env.iter().any(|(name, _)| {
            super::cli::SWITCHES
                .iter()
                .any(|(switch, _)| switch == name)
        })
}

/// Whether `value` holds a `null` anywhere.
fn has_null(value: &Value) -> bool {
    match value {
        Value::Null => true,
        Value::Array(items) => items.iter().any(has_null),
        Value::Object(members) => members.values().any(has_null),
        _ => false,
    }
}

/// Whether an envelope holds a `null` outside `data` (core 5.5).
fn null_outside_data(envelope: &Value) -> bool {
    envelope.as_object().is_some_and(|members| {
        members
            .iter()
            .any(|(key, value)| key != "data" && has_null(value))
    })
}

/// What breaks the contract markers of a document: `contract` and `contractVersion` of an envelope's `meta` or a start
/// line, and `meta.schemaVersion` of a `schema` answer (core 5.6, 13.5).
fn contract_problems(document: &Value) -> Vec<String> {
    let (holder, what) = if document["type"] == "start" {
        (document, "the start line")
    } else if document["type"] == "end" {
        (&document["result"]["meta"], "the end line's meta")
    } else if document.get("type").is_some() {
        return Vec::new();
    } else {
        (&document["meta"], "meta")
    };
    let mut out = Vec::new();
    if holder["contract"] != atip::CONTRACT {
        out.push(format!(
            "{what}.contract is {}, not {}",
            holder["contract"],
            atip::CONTRACT
        ));
    }
    if holder["contractVersion"] != atip::CONTRACT_VERSION {
        out.push(format!(
            "{what}.contractVersion is {}, not {}",
            holder["contractVersion"],
            atip::CONTRACT_VERSION
        ));
    }
    if document["ok"] == true
        && document["meta"]["operation"] == "schema"
        && document["meta"]["schemaVersion"] != atip::CONTRACT_VERSION
    {
        out.push(format!(
            "meta.schemaVersion of a schema answer is {}, not {}",
            document["meta"]["schemaVersion"],
            atip::CONTRACT_VERSION
        ));
    }
    out
}

/// Whether the run ended without a document to expect: a signal, the time limit, or the checker's own signal.
fn ended_early(answer: &Answer) -> bool {
    let outcome = answer.cli();
    outcome.served
        || matches!(outcome.exit, Exit::Signal(_) | Exit::TimedOut)
        || matches!(outcome.exit, Exit::Code(code) if code > 128 && code < 160)
}

/// `L0.envelope`, `L0.no-null`, `L0.contract`: each document of a JSON-mode answer is a valid envelope or stream line,
/// holds no `null` outside `data`, and carries the contract and the minor. A schema finding that is a `null` or a marker
/// is reported by its own check.
fn envelope(ctx: &mut Ctx<'_>, answer: &Answer) {
    if answer.documents.is_empty() {
        if !ended_early(answer) {
            ctx.fail_at(
                "L0.json-mode",
                answer,
                "a JSON-mode request printed no JSON document",
            );
        }
        return;
    }
    let stream = answer.is_stream();
    for document in &answer.documents {
        let nulls = if stream {
            document["type"] == "end" && null_outside_data(&document["result"])
        } else {
            null_outside_data(document)
        };
        if nulls {
            ctx.fail_at("L0.no-null", answer, "a member outside data is null");
        }
        let markers = contract_problems(document);
        for problem in &markers {
            ctx.fail_at("L0.contract", answer, problem.clone());
        }
        if nulls || !markers.is_empty() {
            continue;
        }
        let shape = if stream {
            Shape::StreamLine
        } else {
            Shape::Envelope
        };
        if let Some(why) = atip::check::contract_problem(shape, document) {
            ctx.fail_at("L0.envelope", answer, why);
        }
    }
    if let Some(tool) = answer.meta()["tool"].as_str() {
        if !ctx.tool.is_empty() && tool != ctx.tool {
            ctx.fail_at(
                "L0.envelope",
                answer,
                format!("meta.tool is {tool}, another tool than {}", ctx.tool),
            );
        }
    }
}

/// Whether `text` has no space, tab, CR or LF outside JSON strings.
fn is_compact(text: &str) -> bool {
    let mut in_string = false;
    let mut escaped = false;
    for c in text.chars() {
        if in_string {
            if escaped {
                escaped = false;
            } else if c == '\\' {
                escaped = true;
            } else if c == '"' {
                in_string = false;
            }
        } else if c == '"' {
            in_string = true;
        } else if matches!(c, ' ' | '\t' | '\r' | '\n') {
            return false;
        }
    }
    true
}

/// `L0.compact`: every JSON document is one compact line (core 5).
fn compact(ctx: &mut Ctx<'_>, answer: &Answer) {
    if answer.documents.is_empty() {
        return;
    }
    let stdout = String::from_utf8_lossy(&answer.cli().stdout).into_owned();
    let indented = stdout
        .split('\n')
        .filter(|line| !line.is_empty())
        .any(|line| !is_compact(line))
        || stdout
            .split('\n')
            .filter(|line| !line.trim().is_empty())
            .count()
            > answer.documents.len();
    if indented {
        ctx.fail_at(
            "L0.compact",
            answer,
            "a JSON document is not one compact line",
        );
    }
}

/// `L0.one-document`: stdout of a JSON-mode answer that is no stream is exactly one JSON document and one newline (CLI
/// binding 4.1).
fn one_document(ctx: &mut Ctx<'_>, answer: &Answer) {
    if answer.is_stream() || ended_early(answer) || answer.documents.is_empty() {
        return;
    }
    let stdout = &answer.cli().stdout;
    let body = stdout.strip_suffix(b"\n");
    let one = body.is_some_and(|body| {
        !body.ends_with(b"\n")
            && std::str::from_utf8(body).is_ok()
            && serde_json::from_slice::<Value>(body).is_ok()
    });
    if !one {
        ctx.fail_at(
            "L0.one-document",
            answer,
            format!(
                "stdout holds {} JSON documents, or more than one document and its newline",
                answer.documents.len()
            ),
        );
    }
}

/// `L0.stderr`, `L0.stderr-quiet`: stderr of a JSON-mode answer carries neither the result nor the error, and is empty
/// (CLI binding 4.2).
fn stderr(ctx: &mut Ctx<'_>, answer: &Answer) {
    let outcome = answer.cli();
    if outcome.stderr.is_empty() {
        return;
    }
    let text = String::from_utf8_lossy(&outcome.stderr);
    let carries = text.lines().any(|line| {
        serde_json::from_str::<Value>(line)
            .is_ok_and(|value| value.get("ok").is_some() || answer.documents.contains(&value))
    });
    if carries {
        ctx.fail_at("L0.stderr", answer, "stderr carries the envelope");
    }
    ctx.fail_at(
        "L0.stderr-quiet",
        answer,
        format!(
            "stderr is not empty in JSON mode: {}",
            text.lines().next().unwrap_or_default()
        ),
    );
}

/// `L0.outcome`: the binding's outcome signal agrees with `ok` and `error.refused` (Table T3), and a refusal carries no
/// `data` (core 5.4).
fn outcome(ctx: &mut Ctx<'_>, answer: &Answer) {
    for problem in ctx.outcome_problems(answer) {
        ctx.fail_at("L0.outcome", answer, problem);
    }
    if answer.refused() && answer.data().is_some() {
        ctx.fail_at("L0.outcome", answer, "a refusal carries data");
    }
    ctx.judged("L0.outcome");
}

/// `L0.error-class`: `error.refused` is the code's condition, and `refused` and `retryable` are the registry's (core
/// 6.1.2, 6.5.2). A code the registry lacks is `L0.registry`'s.
fn error_class(ctx: &mut Ctx<'_>, answer: &Answer) {
    let Some(envelope) = answer.envelope() else {
        return;
    };
    let error = &envelope["error"];
    let Some(code) = error["code"].as_str() else {
        return;
    };
    if let Some(refusal) = atip::is_refusal(code) {
        if error["refused"] != refusal {
            ctx.fail_at(
                "L0.error-class",
                answer,
                format!(
                    "{code}: error.refused is {}, its condition makes it {refusal}",
                    error["refused"]
                ),
            );
        }
    }
    let row = ctx.known.row(code).cloned();
    if let Some(row) = row {
        for member in ["refused", "retryable"] {
            if error[member] != row[member] {
                ctx.fail_at(
                    "L0.error-class",
                    answer,
                    format!(
                        "{code}: error.{member} is {}, the registry's is {}",
                        error[member], row[member]
                    ),
                );
            }
        }
    }
}

/// The emitted codes, reasons and warnings of `answer` that the known registries lack.
fn unregistered(known: &Known, answer: &Answer) -> Vec<String> {
    let Some(envelope) = answer.envelope() else {
        return Vec::new();
    };
    let mut out = Vec::new();
    let mut errors = vec![&envelope["error"]];
    if let Some(details) = envelope["error"]["details"].as_array() {
        errors.extend(details);
    }
    if known.errors.is_some() {
        for error in errors {
            let Some(code) = error["code"].as_str() else {
                continue;
            };
            match known.row(code) {
                None => out.push(format!("the code {code} is not in the error registry")),
                Some(row) => {
                    if let Some(reason) = error["reason"].as_str() {
                        let listed = row["reasons"]
                            .as_array()
                            .is_some_and(|reasons| reasons.iter().any(|r| r["reason"] == reason));
                        if !listed {
                            out.push(format!(
                                "the reason {reason} is not registered under {code}"
                            ));
                        }
                    }
                }
            }
        }
    }
    if let Some(warnings) = &known.warnings {
        for warning in envelope["meta"]["warnings"]
            .as_array()
            .into_iter()
            .flatten()
        {
            if let Some(code) = warning["code"].as_str() {
                if !warnings.iter().any(|known| known == code) {
                    out.push(format!("the warning {code} is not in the warning registry"));
                }
            }
        }
    }
    out
}

/// `L0.registry`, for one answer: every emitted code, reason and warning is registered (core 6.5, 6.6, 6.7).
fn registered(ctx: &mut Ctx<'_>, answer: &Answer) {
    for problem in unregistered(&ctx.known, answer) {
        ctx.fail_at("L0.registry", answer, problem);
    }
}

/// `L0.registry`, for the registries: the tool answers them, each row is a valid entry, and with a listed fixture
/// registry they equal the fixture's copy.
fn registry(ctx: &mut Ctx<'_>) {
    const ID: &str = "L0.registry";
    let Some(rows) = ctx.known.errors.clone() else {
        ctx.unprovided(
            ID,
            Detail::new(
                "missing-fixture-entry",
                "the tool answers no schema errors registry and the fixture lists none",
            ),
        );
        return;
    };
    let from_tool = ctx
        .schema_answers
        .get(1)
        .is_some_and(|(_, answer)| answer.succeeded());
    if from_tool {
        for row in &rows {
            if let Some(why) = atip::schema::problems(Shape::RegistryEntry, row).first() {
                ctx.fail(
                    ID,
                    Detail::new("registry", format!("{}: {why}", row["code"])),
                );
            }
        }
    }
    let Registry::Listed(listed) = &ctx.fixture.registry else {
        return;
    };
    if !from_tool {
        return;
    }
    let tool: BTreeSet<String> = rows
        .iter()
        .filter_map(|row| row["code"].as_str().map(str::to_string))
        .collect();
    let fixture: BTreeSet<String> = listed.iter().map(|row| row.code.clone()).collect();
    for code in tool.symmetric_difference(&fixture) {
        let side = if tool.contains(code) {
            "the tool's"
        } else {
            "the fixture's"
        };
        ctx.fail(
            ID,
            Detail::new("registry", format!("{code} is only in {side} registry")),
        );
    }
    for row in listed {
        let Some(found) = rows.iter().find(|entry| entry["code"] == row.code.as_str()) else {
            continue;
        };
        if found["refused"] != row.refused || found["retryable"] != row.retryable {
            ctx.fail(
                ID,
                Detail::new(
                    "registry",
                    format!(
                        "{}: the tool registers refused {} retryable {}, the fixture {} {}",
                        row.code, found["refused"], found["retryable"], row.refused, row.retryable
                    ),
                ),
            );
        }
        if let Some(reasons) = &row.reasons {
            let mut theirs: Vec<String> = found["reasons"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|r| r["reason"].as_str().map(str::to_string))
                .collect();
            let mut ours = reasons.clone();
            theirs.sort();
            ours.sort();
            if theirs != ours {
                ctx.fail(
                    ID,
                    Detail::new(
                        "registry",
                        format!(
                            "{}: the reasons are {theirs:?}, the fixture lists {ours:?}",
                            row.code
                        ),
                    ),
                );
            }
        }
    }
    if let (Some(theirs), Some(ours)) = (&ctx.known.warnings, &ctx.fixture.warnings) {
        let theirs: BTreeSet<&String> = theirs.iter().collect();
        let ours: BTreeSet<&String> = ours.iter().collect();
        if theirs != ours {
            ctx.fail(
                ID,
                Detail::new(
                    "registry",
                    format!("the warning registry is {theirs:?}, the fixture lists {ours:?}"),
                ),
            );
        }
    }
}

/// `L0.refusal-effects`: a refusal changed nothing in the directory and `HOME`, nor the remote state the probe reports
/// (core 4.4, 7.2).
fn refusal_effects(ctx: &mut Ctx<'_>, answer: &Answer) {
    let refused = answer.refused() || answer.cli().exit == Exit::Code(2);
    if !refused {
        return;
    }
    if !answer.changes.is_empty() {
        ctx.fail_at(
            "L0.refusal-effects",
            answer,
            format!(
                "the refusal {} changed {}",
                answer.outcome_words(),
                answer.changes.join(", ")
            ),
        );
    }
}

/// Which check owns a line of `atip::check::envelope_problems`, `None` for the lines an L0 check judges itself.
fn route(line: &str) -> Option<&'static str> {
    let has = |part: &str| line.contains(part);
    if line.starts_with("item ") || has("batch") || has("BATCH") {
        return Some("L2.batch");
    }
    if has("not in the registry")
        || has("not registered under")
        || has("warning registry")
        || has("differs from the registry")
        || has("contradicts the condition")
        || line == "a refusal carries no data"
    {
        return None;
    }
    Some(if line.starts_with("meta.next[") || has("hint") {
        "L1.steps"
    } else if line.starts_with("error:") || line.starts_with("error.details[") {
        "L1.error-field"
    } else if has("meta.fields") || has("Annex F4") || has("kept path") {
        "L1.fields"
    } else if has("data does not follow") || has("meta.output") || has("no schemas answer") {
        "L1.output-data"
    } else if has("preview")
        || has("commit")
        || has("PLAN_STALE")
        || has("destructive")
        || has("planDigest")
    {
        "L2.destructive-preview"
    } else if has("meta.page") || has("next-page") || has("cursor") {
        "L1.paging"
    } else if has("meta.work")
        || has("monitor")
        || has("accepted")
        || has("wait")
        || has("TIMEOUT")
        || has("state ")
    {
        "L2.work"
    } else {
        "L1.answers"
    })
}

/// The document rules of `atip::check::envelope_problems` over `answer` in the context of the catalog and its request,
/// each finding given to its owner (`L1.answers` for the rest). A stream is `L2.stream`'s.
fn rules(ctx: &mut Ctx<'_>, answer: &Answer) {
    let Some(catalog) = ctx.catalog.as_ref() else {
        return;
    };
    if answer.is_stream() || !answer.cli().call.json_mode() {
        return;
    }
    let Some(envelope) = answer.envelope() else {
        return;
    };
    if atip::check::contract_problem(Shape::Envelope, envelope).is_some() {
        return;
    }
    let request = answer.request();
    let lines = atip::check::envelope_problems(catalog, envelope, Some(&request));
    for line in lines {
        let Some(owner) = route(&line) else {
            continue;
        };
        if owner == "L1.error-field" && names_what_to_add(ctx, answer, &line) {
            continue;
        }
        let owner = if ctx.runs(owner) { owner } else { "L1.answers" };
        ctx.fail_at(owner, answer, line);
    }
    if answer.succeeded() && answer.operation.as_deref().is_some_and(|id| id != "schema") {
        ctx.judged("L1.output-data");
    }
}

/// Whether a line saying that `error.field` "does not resolve in the input document" is about a refusal of a constraint
/// that names an argument of the operation the caller can add: core 12.5.3 lets `field` name an argument to add or to
/// remove, so an absent one is right there. `atip::check` 0.4 reads every such pointer as one into the document.
fn names_what_to_add(ctx: &Ctx<'_>, answer: &Answer, line: &str) -> bool {
    if !line.contains("does not resolve") {
        return false;
    }
    let Some(envelope) = answer.envelope() else {
        return false;
    };
    let error = &envelope["error"];
    let Some(operation) = answer.operation.as_deref() else {
        return false;
    };
    let code = error["code"].as_str().unwrap_or_default();
    let declared_code = ctx.op(operation).is_some_and(|op| {
        op["constraints"]
            .as_array()
            .is_some_and(|rules| rules.iter().any(|rule| rule["code"] == code))
    });
    let constraint = error["reason"] == "CONSTRAINT" || declared_code;
    let named = error["field"]
        .as_str()
        .and_then(|field| field.strip_prefix('/'))
        .is_some_and(|name| {
            ctx.arguments(operation)
                .iter()
                .any(|argument| atip::catalog::name_of(argument) == name)
        });
    constraint && named
}

#[cfg(test)]
mod tests {
    use super::{is_compact, route};

    #[test]
    fn compactness_is_read_outside_strings() {
        assert!(is_compact(r#"{"a":"b c","d":[1,2]}"#));
        assert!(!is_compact(r#"{"a": 1}"#));
        assert!(is_compact(r#"{"a":"\" x"}"#));
    }

    #[test]
    fn every_rule_line_has_one_owner() {
        assert_eq!(
            route("meta.next[0]: x is not an operation of the catalog"),
            Some("L1.steps")
        );
        assert_eq!(route("error.code X is not in the registry"), None);
        assert_eq!(
            route("error: field /x does not resolve in the input document"),
            Some("L1.error-field")
        );
        assert_eq!(
            route("data does not follow #/schemas/R: y"),
            Some("L1.output-data")
        );
        assert_eq!(
            route("a preview answers data.planDigest"),
            Some("L2.destructive-preview")
        );
        assert_eq!(
            route("meta.page.nextCursor is present, but"),
            Some("L1.paging")
        );
        assert_eq!(
            route("every answer of a monitor carries meta.work"),
            Some("L2.work")
        );
        assert_eq!(
            route("item 1: refused or retryable differs from the registry"),
            Some("L2.batch")
        );
        assert_eq!(
            route("meta.operation is absent although an operation resolved"),
            Some("L1.answers")
        );
    }
}
