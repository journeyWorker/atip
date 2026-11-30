//! Streams (core 5.3): `start`, events that follow `eventRef`, and `end` with an envelope that agrees with the start line.

use serde_json::Value;

use super::envelope_rules::{contract_problem, envelope_problems};
use super::json::{list, text};
use super::validator::named_rejection;
use super::Request;
use crate::catalog::{name_of_ref, Catalog};
use crate::schema::Shape;

/// The rules over the lines of one stream: each line is a `stream-line`, the order is `start`, events, one `end` whose
/// result is an envelope the rules of [`envelope_problems`] accept (with `request` when it is known), the start line agrees
/// with the end result, and each event's `data` follows the output's `eventRef`.
pub fn stream_problems(
    catalog: &Catalog,
    lines: &[Value],
    request: Option<&Request>,
) -> Vec<String> {
    for (i, line) in lines.iter().enumerate() {
        if let Some(why) = contract_problem(Shape::StreamLine, line) {
            return vec![format!("line {i}: {why}")];
        }
    }
    let kind = |line: &Value| line["type"].as_str().unwrap_or_default().to_string();
    if lines.first().map(kind).as_deref() != Some("start") {
        return vec!["a stream begins with a start line".to_string()];
    }
    let Some(end_at) = lines.iter().position(|line| line["type"] == "end") else {
        return vec!["a stream without an end line was cut off".to_string()];
    };
    if end_at != lines.len() - 1 {
        return vec!["no line follows the end line".to_string()];
    }
    let count = |name: &str| lines.iter().filter(|line| line["type"] == name).count();
    if count("start") != 1 || count("end") != 1 {
        return vec!["a stream has one start and one end line".to_string()];
    }
    let start = &lines[0];
    let result = &lines[end_at]["result"];
    let meta = &result["meta"];
    let mut out = Vec::new();
    let Some(operation) = catalog.operation(&text(&start["operation"])) else {
        return vec![format!(
            "start.operation {} is not an operation of the catalog",
            text(&start["operation"])
        )];
    };
    let streams: Vec<&Value> = list(&operation["outputs"])
        .iter()
        .filter(|output| output["kind"] == "stream")
        .collect();
    if streams.is_empty() {
        out.push(format!(
            "{} declares no stream output",
            text(&start["operation"])
        ));
    }
    for key in [
        "tool",
        "toolVersion",
        "contract",
        "contractVersion",
        "schemaVersion",
    ] {
        if start.get(key) != meta.get(key) {
            out.push(format!(
                "the start line's {key} {} differs from the end result's {}",
                text(&start[key]),
                text(&meta[key])
            ));
        }
    }
    if start.get("operation") != meta.get("operation") {
        out.push("the start line's operation differs from the end result's".to_string());
    }
    if start.get("output") != meta.get("output") {
        out.push("the start line's output differs from the end result's".to_string());
    }
    if streams.len() > 1 && start.get("output").is_none() {
        out.push(
            "start.output names the stream output when the operation declares more than one output"
                .to_string(),
        );
    }
    let output = match start.get("output") {
        None => (streams.len() == 1).then(|| streams[0]),
        Some(name) => streams
            .iter()
            .copied()
            .find(|output| name_of_ref(&text(&output["schemaRef"])) == text(name)),
    };
    let Some(output) = output else {
        out.push(format!(
            "start.output {} names none of the stream outputs",
            text(&start["output"])
        ));
        return out;
    };
    if let Some(answer) = catalog.schemas.get(&*text(&start["operation"])) {
        let schemas = answer["schemas"].as_object().cloned().unwrap_or_default();
        let event_ref = text(&output["eventRef"]);
        for (i, line) in lines.iter().enumerate() {
            if line["type"] == "event" {
                if let Some(why) = named_rejection(&schemas, name_of_ref(&event_ref), &line["data"])
                {
                    out.push(format!(
                        "line {i}: event data does not follow {event_ref}: {why}"
                    ));
                }
            }
        }
    }
    out.extend(envelope_problems(catalog, result, request));
    out
}
