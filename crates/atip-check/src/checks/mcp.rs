//! The checks of the MCP binding alone (MCP binding 2 to 6): what the three umbrella tools, the tool result, the
//! JSON-RPC framing, `server/discover` and its instructions, progress notifications and MCP `2026-07-28` alone add to
//! the core. The calls the rendering of Table T9 never makes (another tool, a missing operation, an operation through
//! the tool of another effect, `arguments` that is no object or too long, a `progressToken`, `tools/list`, a request of
//! another revision or without the protocol fields) go through [`McpDriver`]'s raw calls; the tool
//! result, the requests the server sent and the notifications of every answer of the run are judged by [`judge`].
//!
//! [`McpDriver`]: crate::driver::McpDriver

use std::rc::Rc;

use serde_json::{json, Map, Value};

use super::compare::{differences, show};
use super::{Ctx, Res};
use crate::driver::mcp::{Exchange, Raw};
use crate::driver::{Answer, State};
use crate::report::{CheckResult, Detail};

/// The progress token the checker gives a call that asks for progress notifications.
const TOKEN: &str = "atip-check-progress";

/// The state the raw calls of a run use: the shared copy in interface mode, a fresh one in a deep run.
fn state(ctx: &Ctx<'_>) -> State {
    if ctx.deep {
        State::Fresh
    } else {
        State::Shared
    }
}

/// Sends `raw` and records its answer with the run's.
fn send(ctx: &mut Ctx<'_>, raw: &Raw) -> Res<Rc<Answer>> {
    let state = state(ctx);
    let answer = ctx.mcp().send_raw(raw, state)?;
    ctx.seen(&answer);
    Ok(answer)
}

/// The tool of the operation `id`'s effect.
fn tool_of(ctx: &Ctx<'_>, id: &str) -> String {
    ctx.effect(id)
}

/// The arguments a generated call of `id` gives: its fixture request or example, else none.
fn base_of(ctx: &Ctx<'_>, id: &str) -> Map<String, Value> {
    ctx.covered()
        .into_iter()
        .find(|(covered, _)| covered == id)
        .map_or_default(|(_, base)| base)
}

/// Runs the checks of the MCP binding that send calls of their own, before the core's input checks.
pub fn run(ctx: &mut Ctx<'_>) -> Res<()> {
    if ctx.runs("L0.mcp-tools-list") {
        tools_list(ctx)?;
    }
    if ctx.runs("L0.mcp-unknown-tool") {
        unknown_tool(ctx)?;
    }
    if ctx.runs("L0.mcp-revision") {
        revision(ctx)?;
    }
    if ctx.runs("L1.mcp-discover") {
        discover(ctx)?;
    }
    if ctx.runs("L1.mcp-resolution") {
        resolution(ctx)?;
    }
    Ok(())
}

/// Runs the checks of the MCP binding that judge what the core checks left, after them.
pub fn run_after(ctx: &mut Ctx<'_>) -> Res<()> {
    if ctx.runs("L2.mcp-progress") {
        progress(ctx)?;
    }
    if ctx.runs("L0.mcp-no-prompt") {
        ctx.judged("L0.mcp-no-prompt");
    }
    Ok(())
}

/// What one MCP answer of the run adds: the tool result (`L0.mcp-result`), no request of the server
/// (`L0.mcp-no-prompt`), no progress notification without a token (`L2.mcp-progress`).
pub fn judge(ctx: &mut Ctx<'_>, answer: &Answer) {
    let Some(exchange) = answer.mcp() else {
        return;
    };
    if ctx.runs("L0.mcp-result") {
        for problem in result_problems(exchange) {
            ctx.fail_at("L0.mcp-result", answer, problem);
        }
        ctx.judged("L0.mcp-result");
    }
    if ctx.runs("L0.mcp-no-prompt") && !exchange.server_requests.is_empty() {
        let methods: Vec<String> = exchange
            .server_requests
            .iter()
            .map(|request| request["method"].as_str().unwrap_or("?").to_string())
            .collect();
        ctx.fail_at(
            "L0.mcp-no-prompt",
            answer,
            format!(
                "the server sent {} during the call: an ATIP MCP server asks nothing mid-call (MCP binding 2.2.4)",
                methods.join(", ")
            ),
        );
    }
    if ctx.runs("L2.mcp-progress") && exchange.token().is_none() && !exchange.progress().is_empty()
    {
        ctx.fail_at(
            "L2.mcp-progress",
            answer,
            format!(
                "{} progress notifications without a progressToken (MCP binding 6.2)",
                exchange.progress().len()
            ),
        );
    }
}

/// What breaks the tool result of MCP binding 3.1 in `exchange`: a call of an umbrella tool answers a JSON-RPC result
/// (not an error) of `resultType` `"complete"` whose `structuredContent` is the envelope and whose `content` is one text
/// block holding the same JSON; no `nextCursor`; nothing but JSON-RPC messages on stdout. The JSON-RPC error of an unknown tool is
/// `L0.mcp-unknown-tool`'s; an unhandled crash's `-32603` leaves no envelope, which `L0.envelope` reports.
fn result_problems(exchange: &Exchange) -> Vec<String> {
    let mut out: Vec<String> = exchange
        .stray
        .iter()
        .take(1)
        .map(|line| format!("stdout carries a line that is no JSON-RPC message: {line:?}"))
        .collect();
    let umbrella = exchange.request["params"]["name"]
        .as_str()
        .and_then(atip::mcp::tool_effect)
        .is_some();
    if !umbrella || exchange.response.is_none() {
        return out;
    }
    if let Some(error) = exchange.rpc_error() {
        if error["code"] != -32603 {
            out.push(format!(
                "a call of an umbrella tool answered the JSON-RPC error {}: every outcome is a result (MCP binding 4.1)",
                error["code"]
            ));
        }
        return out;
    }
    let Some(result) = exchange.result() else {
        return out;
    };
    if result["resultType"] != "complete" {
        out.push(format!(
            "the result has resultType {}, not \"complete\" (MCP binding 3.1, 2.2.4)",
            result
                .get("resultType")
                .map_or_else(|| "absent".to_string(), Value::to_string)
        ));
    }
    let envelope = &result["structuredContent"];
    if !envelope.is_object() {
        out.push("structuredContent is not the envelope object".to_string());
    }
    match result["content"].as_array().map(Vec::as_slice) {
        Some([block]) if block["type"] == "text" => {
            match block["text"].as_str().map(serde_json::from_str::<Value>) {
                Some(Ok(parsed)) => {
                    if let Some(at) = differences(&parsed, envelope).first() {
                        out.push(format!(
                            "the text block differs from structuredContent at {}",
                            show(&parsed, envelope, at)
                        ));
                    }
                }
                _ => out.push("the text block is not the envelope as JSON".to_string()),
            }
        }
        _ => out.push("content is not one text block".to_string()),
    }
    if result.get("nextCursor").is_some() {
        out.push(
            "a tools/call result carries nextCursor, which is tools/list's alone (MCP binding 3.2)"
                .to_string(),
        );
    }
    out
}

/// `L0.mcp-tools-list`: `tools/list` is the fixed list of MCP binding 5.2: `read`, `write`, `destructive` in that order,
/// each with its description, the shared `inputSchema` and `outputSchema` and the annotations of Table T3b, nothing
/// else (no `title`, no `execution`, no `openWorldHint`); the result of `resultType` `"complete"`, with no
/// `nextCursor`, and the fixed caching hints `ttlMs` 86400000 and `cacheScope` `"public"`.
fn tools_list(ctx: &mut Ctx<'_>) -> Res<()> {
    const ID: &str = "L0.mcp-tools-list";
    let state = state(ctx);
    let exchange = ctx.mcp().rpc(&Raw::method("tools/list"), state)?;
    let detail =
        |message: String| Detail::new("mcp-tools-list", message).with_mcp(exchange.rendering());
    let Some(result) = exchange.result() else {
        ctx.fail(
            ID,
            detail(format!(
                "tools/list answered no result: {}",
                exchange
                    .error
                    .clone()
                    .unwrap_or_else(|| exchange.rendering())
            )),
        );
        return Ok(());
    };
    let mut problems = Vec::new();
    let tools: &[Value] = result["tools"].as_array().map_or(&[], Vec::as_slice);
    let names: Vec<&str> = tools
        .iter()
        .map(|tool| tool["name"].as_str().unwrap_or("?"))
        .collect();
    if names != ["read", "write", "destructive"] {
        problems.push(format!(
            "tools/list names {names:?}, not read, write, destructive in that order"
        ));
    }
    for expected in atip::mcp::tools_list() {
        let name = expected["name"].as_str().unwrap_or_default();
        let Some(tool) = tools.iter().find(|tool| tool["name"] == name) else {
            continue;
        };
        for member in ["description", "inputSchema", "outputSchema", "annotations"] {
            if let Some(at) = differences(&tool[member], &expected[member]).first() {
                problems.push(format!(
                    "{name}.{member} is not the fixed one ({})",
                    show(&tool[member], &expected[member], at)
                ));
            }
        }
        if let Some(extra) = tool.as_object().and_then(|tool| {
            tool.keys()
                .find(|key| expected.get(key.as_str()).is_none())
                .cloned()
        }) {
            problems.push(format!(
                "{name} has the member {extra}, which the fixed list has not"
            ));
        }
    }
    if result.get("nextCursor").is_some() {
        problems.push("tools/list carries nextCursor: the three tools are one page".to_string());
    }
    if result["resultType"] != "complete" {
        problems.push(format!(
            "tools/list has resultType {}, not \"complete\"",
            result["resultType"]
        ));
    }
    if result["ttlMs"] != atip::mcp::TOOLS_LIST_TTL_MS || result["cacheScope"] != "public" {
        problems.push(format!(
            "tools/list has ttlMs {} and cacheScope {}, not the fixed 86400000 and \"public\" (MCP binding 5.2.1)",
            result["ttlMs"], result["cacheScope"]
        ));
    }
    for problem in problems {
        ctx.fail(ID, detail(problem));
    }
    ctx.judged(ID);
    Ok(())
}

/// `L0.mcp-unknown-tool`: a `tools/call` of a name that is none of the three tools, an operation id among them, is the
/// JSON-RPC error `-32602` whose `data` is the failure envelope `OPERATION_NOT_FOUND`, refused, `expected` the three
/// names, and no result (MCP binding 2.1.2 step 1, Table T3).
fn unknown_tool(ctx: &mut Ctx<'_>) -> Res<()> {
    const ID: &str = "L0.mcp-unknown-tool";
    for name in ["nosuch_tool", "schema"] {
        let answer = send(ctx, &Raw::call(name, json!({"operation": "schema"})))?;
        for problem in unknown_tool_problems(&answer) {
            ctx.fail_at(ID, &answer, format!("tools/call {name}: {problem}"));
        }
    }
    ctx.judged(ID);
    Ok(())
}

fn unknown_tool_problems(answer: &Answer) -> Vec<String> {
    let Some(exchange) = answer.mcp() else {
        return Vec::new();
    };
    let Some(error) = exchange.rpc_error() else {
        return vec![match exchange.result() {
            Some(_) => "answered a tool result, not the JSON-RPC error -32602".to_string(),
            None => format!("answered nothing: {}", answer.outcome_words()),
        }];
    };
    let mut out = Vec::new();
    if error["code"] != atip::mcp::INVALID_PARAMS {
        out.push(format!(
            "the JSON-RPC error is {}, not -32602",
            error["code"]
        ));
    }
    let envelope = &error["data"];
    if !envelope.is_object() {
        out.push("the error carries no failure envelope as data".to_string());
        return out;
    }
    if envelope["error"]["code"] != "OPERATION_NOT_FOUND" || envelope["error"]["refused"] != true {
        out.push(format!(
            "the envelope's error is {}, not a refusal OPERATION_NOT_FOUND",
            envelope["error"]["code"]
        ));
    }
    if envelope["error"]["expected"] != json!(["read", "write", "destructive"]) {
        out.push(format!(
            "expected is {}, not the three tool names",
            envelope["error"]["expected"]
        ));
    }
    out
}

/// `L0.mcp-revision`: the server speaks MCP `2026-07-28` alone (MCP binding 2.3): a request of another revision is the
/// JSON-RPC error `-32022` with `data` `{supported: ["2026-07-28"], requested}`, and a request without the protocol
/// fields, an `initialize` handshake or one that names no client capabilities, is the JSON-RPC error `-32602`; none of
/// them answers a result.
fn revision(ctx: &mut Ctx<'_>) -> Res<()> {
    const ID: &str = "L0.mcp-revision";
    let state = state(ctx);
    let other = "2025-11-25";
    let mut problems = Vec::new();
    let older = ctx
        .mcp()
        .rpc(&Raw::method("tools/list").in_version(other), state)?;
    match (older.rpc_error(), older.result()) {
        (Some(error), None) if error["code"] == atip::mcp::UNSUPPORTED_PROTOCOL_VERSION => {
            let want = json!({"supported": [atip::mcp::REVISION], "requested": other});
            if error["data"] != want {
                problems.push((
                    older.rendering(),
                    format!("the -32022 error carries data {}, not {want}", error["data"]),
                ));
            }
        }
        _ => problems.push((
            older.rendering(),
            format!(
                "a request of revision {other} is not refused with the JSON-RPC error -32022 (MCP binding 2.3.2)"
            ),
        )),
    }
    let bare = [
        (
            "initialize",
            json!({"protocolVersion": other, "capabilities": {}, "clientInfo": {"name": "atip-check", "version": env!("CARGO_PKG_VERSION")}}),
        ),
        (
            "tools/list",
            json!({"_meta": {atip::mcp::VERSION_KEY: atip::mcp::REVISION}}),
        ),
    ];
    for (method, params) in bare {
        let exchange = ctx.mcp().rpc(&Raw::method(method).bare(params), state)?;
        let refused = exchange.result().is_none()
            && exchange
                .rpc_error()
                .is_some_and(|error| error["code"] == atip::mcp::INVALID_PARAMS);
        if !refused {
            problems.push((
                exchange.rendering(),
                format!(
                    "{method} without the protocol fields of MCP 2026-07-28 is not the JSON-RPC error -32602 (MCP binding 2.3.1)"
                ),
            ));
        }
    }
    for (rendering, problem) in problems {
        ctx.fail(ID, Detail::new("mcp-revision", problem).with_mcp(rendering));
    }
    ctx.judged(ID);
    Ok(())
}

/// `L1.mcp-discover`: `server/discover` answers a result of `resultType` `"complete"` naming `2026-07-28` alone in
/// `supportedVersions`, the `tools` capability and the caching hints (`cacheScope` `"public"`, an integer `ttlMs`), and
/// the first line of its `instructions` points at `read` with `{"operation":"schema"}`, at L2 naming `skills_show` too
/// (MCP binding 5.1.3, 5.1.4).
fn discover(ctx: &mut Ctx<'_>) -> Res<()> {
    const ID: &str = "L1.mcp-discover";
    let state = state(ctx);
    let exchange = ctx.mcp().rpc(&Raw::method("server/discover"), state)?;
    let mut problems = Vec::new();
    match exchange.result() {
        None => problems.push(format!(
            "server/discover answered no result: {}",
            exchange
                .error
                .clone()
                .unwrap_or_else(|| exchange.rendering())
        )),
        Some(result) => {
            if result["resultType"] != "complete" {
                problems.push(format!(
                    "resultType is {}, not \"complete\"",
                    result["resultType"]
                ));
            }
            if result["supportedVersions"] != json!([atip::mcp::REVISION]) {
                problems.push(format!(
                    "supportedVersions is {}, not [\"{}\"]",
                    result["supportedVersions"],
                    atip::mcp::REVISION
                ));
            }
            if !result["capabilities"]["tools"].is_object() {
                problems.push("capabilities declares no tools".to_string());
            }
            if result["cacheScope"] != "public" || result["ttlMs"].as_u64().is_none() {
                problems.push(format!(
                    "the caching hints are ttlMs {} and cacheScope {}, not an integer of at least 0 and \"public\"",
                    result["ttlMs"], result["cacheScope"]
                ));
            }
            match result["instructions"].as_str() {
                None => problems.push("the result has no instructions".to_string()),
                Some(text) => {
                    problems.extend(atip::mcp::instructions_problem(text, ctx.level >= 2));
                }
            }
        }
    }
    for problem in problems {
        ctx.fail(
            ID,
            Detail::new("mcp-discover", format!("server/discover: {problem}"))
                .with_mcp(exchange.rendering()),
        );
    }
    ctx.judged(ID);
    Ok(())
}

/// What keeps `answer` from the refusal `code` with one of `reasons` (none: no reason) at `field`.
fn refusal_problems(
    answer: &Answer,
    code: &str,
    reasons: &[&str],
    field: Option<&str>,
) -> Vec<String> {
    let mut out = Vec::new();
    if answer.code() != Some(code) || !answer.refused() {
        out.push(format!(
            "{} answered {}, not a refusal with {code}",
            answer.rendering(),
            answer.outcome_words()
        ));
        return out;
    }
    let reason_ok = match answer.reason() {
        Some(reason) => reasons.contains(&reason),
        None => reasons.is_empty(),
    };
    if !reason_ok {
        out.push(format!(
            "{} answered reason {}, not {}",
            answer.rendering(),
            answer.reason().unwrap_or("none"),
            reasons.join(" or ")
        ));
    }
    if field.is_some() && answer.field() != field {
        out.push(format!(
            "{} names field {:?}, not {:?}",
            answer.rendering(),
            answer.field(),
            field.unwrap_or_default()
        ));
    }
    out
}

/// `L1.mcp-resolution`: a `tools/call` is resolved in the order of MCP binding 2.1.2. A missing `operation` is
/// `MISSING_ARGUMENT` and one that is no string `INVALID_VALUE`, at `/operation`; every operation called through either
/// tool of another effect is refused with `WRONG_TOOL` at `/operation`, `meta.operation` the operation and the hint the
/// same step (2.1.3); `arguments` that is present and no object is `NOT_OBJECT` at `/arguments` with `received` unless it
/// is `null`, and an omitted one is `{}` (2.2.1); `arguments` longer than `input.maxBytes` is `INPUT_TOO_LARGE` at
/// `""`, also when it is no object (step 5). Two faults at once are answered for the earlier step. The unknown
/// operation and the group are `L0.unknown-operation`'s and `L1.groups`'.
fn resolution(ctx: &mut Ctx<'_>) -> Res<()> {
    const ID: &str = "L1.mcp-resolution";
    let fail = |ctx: &mut Ctx<'_>, answer: &Answer, problems: Vec<String>| {
        for problem in problems {
            ctx.fail_at(ID, answer, problem);
        }
    };
    let missing = send(ctx, &Raw::call("read", json!({"arguments": {}})))?;
    let problems = refusal_problems(
        &missing,
        "INPUT_INVALID",
        &["MISSING_ARGUMENT"],
        Some("/operation"),
    );
    fail(ctx, &missing, problems);
    let number = send(ctx, &Raw::call("read", json!({"operation": 42})))?;
    let problems = refusal_problems(
        &number,
        "INPUT_INVALID",
        &["INVALID_VALUE"],
        Some("/operation"),
    );
    fail(ctx, &number, problems);
    let omitted = send(ctx, &Raw::call("read", json!({"operation": "schema"})))?;
    if !omitted.succeeded() {
        fail(ctx, &omitted, vec![format!(
            "schema with arguments omitted answered {}: an omitted arguments is the empty input document",
            omitted.outcome_words()
        )]);
    }
    for (given, received) in [(json!([]), true), (json!("x"), true), (Value::Null, false)] {
        let answer = send(
            ctx,
            &Raw::call("read", json!({"operation": "schema", "arguments": given})),
        )?;
        let mut problems = refusal_problems(
            &answer,
            "INPUT_INVALID",
            &["NOT_OBJECT"],
            Some("/arguments"),
        );
        let got = answer
            .envelope()
            .and_then(|envelope| envelope["error"].get("received"));
        if problems.is_empty()
            && (got.is_some() != received || got.is_some_and(|got| *got != given))
        {
            problems.push(format!(
                "NOT_OBJECT for arguments {given} carries received {}: the value given, unless it is null",
                got.map_or_else(|| "absent".to_string(), Value::to_string)
            ));
        }
        fail(ctx, &answer, problems);
    }
    let ids = ctx.operation_ids();
    for id in &ids {
        let effect = tool_of(ctx, id);
        let base = base_of(ctx, id);
        for tool in atip::mcp::TOOLS.map(atip::mcp::tool_name) {
            if tool == effect {
                continue;
            }
            let answer = send(
                ctx,
                &Raw::call(tool, json!({"operation": id, "arguments": base})),
            )?;
            let mut problems = refusal_problems(
                &answer,
                "INPUT_INVALID",
                &["WRONG_TOOL"],
                Some("/operation"),
            );
            if problems.is_empty() {
                problems.extend(wrong_tool_problems(&answer, id, &effect, &base));
            }
            fail(ctx, &answer, problems);
        }
    }
    // The order: each pair answered for its earlier step.
    let other = ids
        .iter()
        .find(|id| tool_of(ctx, id) != "read")
        .cloned()
        .unwrap_or_else(|| "schema".to_string());
    let through = if tool_of(ctx, &other) == "read" {
        "write"
    } else {
        "read"
    };
    // the unknown tool alone is `L0.mcp-unknown-tool`'s: the pair is judged only where the server answers it right
    let single = send(
        ctx,
        &Raw::call("nosuch_tool", json!({"operation": "schema"})),
    )?;
    let unknown = send(ctx, &Raw::call("nosuch_tool", json!({})))?;
    if unknown_tool_problems(&single).is_empty()
        && !unknown.mcp().is_some_and(|exchange| {
            exchange
                .rpc_error()
                .is_some_and(|error| error["code"] == atip::mcp::INVALID_PARAMS)
        })
    {
        fail(ctx, &unknown, vec![format!(
            "an unknown tool with no operation answered {}: the tool name is resolved first (-32602)",
            unknown.outcome_words()
        )]);
    }
    // the size before the input document is read: a long string is too large before it is no object
    let max = ctx
        .op("schema")
        .and_then(|op| op["input"]["maxBytes"].as_u64())
        .unwrap_or(4096);
    let long = "x".repeat(usize::try_from(max).unwrap_or(4096) + 1);
    for given in [json!(long), json!({ "atipCheck": long })] {
        let answer = send(
            ctx,
            &Raw::call("read", json!({"operation": "schema", "arguments": given})),
        )?;
        let problems = refusal_problems(&answer, "INPUT_TOO_LARGE", &["TOO_MANY_BYTES"], Some(""));
        fail(ctx, &answer, problems);
    }
    let pairs = [
        (
            Raw::call("read", json!({"operation": "nosuch_xyz", "arguments": []})),
            "OPERATION_NOT_FOUND",
            None,
            "an unknown operation with arguments that is no object",
        ),
        (
            Raw::call(through, json!({"operation": other, "arguments": []})),
            "INPUT_INVALID",
            Some("WRONG_TOOL"),
            "an operation through another tool with arguments that is no object",
        ),
        (
            Raw::call(
                through,
                json!({"operation": other, "arguments": {"bogusXyz": 1}}),
            ),
            "INPUT_INVALID",
            Some("WRONG_TOOL"),
            "an operation through another tool with an unknown argument",
        ),
    ];
    for (raw, code, reason, what) in pairs {
        let answer = send(ctx, &raw)?;
        if answer.code() != Some(code) || answer.reason() != reason {
            fail(
                ctx,
                &answer,
                vec![format!(
                "{what} answered {}, not {code}{}: the earlier step of MCP binding 2.1.2 answers",
                answer.outcome_words(),
                reason.map_or_else(String::new, |reason| format!(" ({reason})"))
            )],
            );
        }
    }
    ctx.judged(ID);
    Ok(())
}

/// What keeps a `WRONG_TOOL` refusal of `id` (effect `effect`) called with `base` from MCP binding 2.1.3:
/// `meta.operation` the operation, the hint the same step, its text naming the tool of the effect.
fn wrong_tool_problems(
    answer: &Answer,
    id: &str,
    effect: &str,
    base: &Map<String, Value>,
) -> Vec<String> {
    let mut out = Vec::new();
    if answer.meta()["operation"] != id {
        out.push(format!(
            "WRONG_TOOL of {id} has meta.operation {}, not the operation",
            answer.meta()["operation"]
        ));
    }
    let hint = answer
        .envelope()
        .map_or(&Value::Null, |envelope| &envelope["error"]["hint"]);
    let arguments = hint.get("arguments").cloned().unwrap_or_else(|| json!({}));
    if hint["operation"] != id
        || arguments != Value::Object(base.clone())
        || hint.get("missing").is_some()
    {
        out.push(format!(
            "WRONG_TOOL of {id} hints {hint}, not the same step: the operation with the arguments given"
        ));
    } else if !hint["text"]
        .as_str()
        .is_some_and(|text| text.contains(effect))
    {
        out.push(format!(
            "WRONG_TOOL of {id}: the hint's text does not name the tool {effect}"
        ));
    }
    out
}

/// `L2.mcp-progress`: a call of a stream operation with a `progressToken` is preceded by one `notifications/progress`
/// per stream event, each with the caller's token, `progress` counting 1, 2, … and `message` the event's data as compact
/// JSON; without a token no progress notification comes, on any call of the run ([`judge`]) (MCP binding 6.2).
fn progress(ctx: &mut Ctx<'_>) -> Res<()> {
    const ID: &str = "L2.mcp-progress";
    let streams: Vec<String> = ctx
        .operation_ids()
        .into_iter()
        .filter(|id| {
            ctx.op(id).is_some_and(|op| {
                op["outputs"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .any(|output| output["kind"] == "stream")
            }) && !ctx.fixture.is_not_run(id)
        })
        .collect();
    let covered = ctx.covered();
    let mut ran = false;
    for id in streams {
        let Some((_, base)) = covered.iter().find(|(covered, _)| *covered == id).cloned() else {
            continue;
        };
        let tool = tool_of(ctx, &id);
        let raw =
            Raw::call(&tool, json!({"operation": id, "arguments": base})).with_token(json!(TOKEN));
        let answer = send(ctx, &raw)?;
        ran = true;
        if !ctx.listed_ok(ID, &answer) {
            continue;
        }
        let Some(exchange) = answer.mcp() else {
            continue;
        };
        let mut problems = Vec::new();
        for (at, note) in exchange.progress().into_iter().enumerate() {
            let params = &note["params"];
            if params["progressToken"] != TOKEN {
                problems.push(format!(
                    "notification {at} carries the token {}, not the caller's",
                    params["progressToken"]
                ));
            }
            if params["progress"] != json!(at + 1) {
                problems.push(format!(
                    "notification {at} has progress {}, not the event count {}",
                    params["progress"],
                    at + 1
                ));
            }
            let message = params["message"].as_str();
            if !message.is_some_and(|text| {
                serde_json::from_str::<Value>(text).is_ok() && super::documents::is_compact(text)
            }) {
                problems.push(format!(
                    "notification {at}: message {} is not the event's data as compact JSON",
                    params["message"]
                ));
            }
        }
        for problem in problems {
            ctx.fail_at(ID, &answer, problem);
        }
    }
    if !ran {
        ctx.set(ID, CheckResult::Unsupported);
    } else {
        ctx.judged(ID);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use serde_json::{json, Value};

    use super::result_problems;
    use crate::driver::mcp::Exchange;

    fn exchange(mut result: Value) -> Exchange {
        if result.get("resultType").is_none() {
            result["resultType"] = json!("complete");
        }
        Exchange {
            request: json!({"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "read", "arguments": {"operation": "status"}}}),
            response: Some(json!({"jsonrpc": "2.0", "id": 1, "result": result})),
            notifications: Vec::new(),
            server_requests: Vec::new(),
            stray: Vec::new(),
            error: None,
            timed_out: false,
            rendered: true,
            elapsed: Duration::ZERO,
        }
    }

    #[test]
    fn the_text_block_mirrors_structured_content() {
        let envelope = json!({"ok": true, "data": {"n": 1}});
        let good = exchange(
            json!({"structuredContent": envelope, "content": [{"type": "text", "text": "{\"ok\":true,\"data\":{\"n\":1}}"}]}),
        );
        assert!(result_problems(&good).is_empty());
        let other = exchange(
            json!({"structuredContent": envelope, "content": [{"type": "text", "text": "{\"ok\":true,\"data\":{\"n\":2}}"}]}),
        );
        assert_eq!(result_problems(&other).len(), 1);
        let two = exchange(json!({"structuredContent": envelope, "content": []}));
        assert_eq!(result_problems(&two), ["content is not one text block"]);
        let input_required = exchange(
            json!({"resultType": "input_required", "structuredContent": envelope, "content": [{"type": "text", "text": "{\"ok\":true,\"data\":{\"n\":1}}"}]}),
        );
        assert_eq!(result_problems(&input_required).len(), 1);
    }
}
