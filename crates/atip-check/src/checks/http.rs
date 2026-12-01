//! The checks of the HTTP binding alone (HTTP binding 2 to 7): what a route, a method, a media type, a credential, a
//! status and an event stream add to the core. The requests the rendering of Table T9 never makes (another method,
//! another media type, a query string, a body that is not JSON or too long, a missing or invalid credential, two of
//! those at once) go through [`HttpDriver::send_raw`]; the statuses, the media types and the event streams of every
//! answer of the run are judged by [`judge`].

use std::rc::Rc;
use std::time::Duration;

use serde_json::{json, Map, Value};

use super::{Ctx, Res};
use crate::driver::http::{Credential, Raw};
use crate::driver::{Answer, State};
use crate::report::{CheckResult, Detail};
use crate::wire;

/// How long a request whose `Content-Length` is over `input.maxBytes` waits for its answer with no body sent.
const BEFORE_THE_BODY: Duration = Duration::from_secs(5);

/// The request every raw request starts from: the probe's operation and its arguments, with a valid credential.
struct Probe {
    operation: String,
    arguments: Map<String, Value>,
}

impl Probe {
    fn body(&self) -> Vec<u8> {
        Value::Object(self.arguments.clone())
            .to_string()
            .into_bytes()
    }

    fn raw(&self) -> Raw {
        Raw::post(&self.operation, self.body())
    }
}

/// Which single faults the server answered as Table T10 says: the order of two faults is judged only where each one
/// alone was (`L0.http-order` owns the order, not the steps).
#[derive(Debug, Default)]
struct Singles {
    method: bool,
    media: bool,
    query: bool,
    credential: bool,
    caller: bool,
    size: bool,
    not_json: bool,
}

/// The state the raw requests of a run use: the shared copy in interface mode, a fresh one in a deep run.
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
    let answer = ctx.http().send_raw(raw, state)?;
    ctx.seen(&answer);
    Ok(answer)
}

fn status(answer: &Answer) -> Option<u16> {
    answer
        .http()
        .and_then(crate::driver::http::Exchange::status)
}

fn header<'a>(answer: &'a Answer, name: &str) -> Option<&'a str> {
    answer
        .http()
        .and_then(|exchange| exchange.response.as_ref())
        .and_then(|response| response.header(name))
}

/// What keeps `answer` from being the refusal of Table T10 with `want_status`, `code`, one of `reasons` (none: no
/// reason) and, for a framing failure, `field` `""`.
fn refusal_problems(
    answer: &Answer,
    want_status: u16,
    code: &str,
    reasons: &[&str],
) -> Vec<String> {
    let mut out = Vec::new();
    let got = status(answer);
    if got != Some(want_status) {
        out.push(format!(
            "{} answered {} with status {}, not {want_status}",
            answer.rendering(),
            answer.outcome_words(),
            got.map_or_else(|| "none".to_string(), |status| status.to_string())
        ));
        return out;
    }
    if answer.code() != Some(code) || !answer.refused() {
        out.push(format!(
            "{} answered {}, not a refusal with {code}",
            answer.rendering(),
            answer.outcome_words()
        ));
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
    if matches!(code, "INPUT_INVALID" | "INPUT_TOO_LARGE") && answer.field() != Some("") {
        out.push(format!(
            "{} names field {:?}, not \"\": a framing failure names the request as a whole",
            answer.rendering(),
            answer.field()
        ));
    }
    out
}

/// What `meta` of a refusal says wrong of how far the route resolved (core 5.6, 5.8, Table T10): a refusal of a step
/// from the body on (`413`, `NOT_JSON`, `NOT_OBJECT`) carries the operation and the `schemaVersion` of the output the
/// request would have produced; one before the route resolves (`405`, `415`, the query string) carries no operation and
/// `1.0`. Nothing for the steps in between, which depend on what the deployment requires.
fn meta_problems(ctx: &Ctx<'_>, answer: &Answer) -> Vec<String> {
    let (Some(envelope), Some(catalog)) = (answer.envelope(), ctx.catalog.as_ref()) else {
        return Vec::new();
    };
    let reason = envelope["error"]["reason"].as_str();
    let resolved = envelope["error"]["code"] == "INPUT_TOO_LARGE"
        || matches!(reason, Some("NOT_JSON" | "NOT_OBJECT"));
    let before = matches!(status(answer), Some(405 | 415))
        || (status(answer) == Some(400) && reason == Some("SYNTAX"));
    let (operation, version) = if resolved {
        match answer.operation.as_deref() {
            Some(id) => (Some(id), catalog.schema_version(id)),
            None => return Vec::new(),
        }
    } else if before {
        (None, "1.0")
    } else {
        return Vec::new();
    };
    let meta = &envelope["meta"];
    let mut out = Vec::new();
    if meta["operation"].as_str() != operation {
        out.push(format!(
            "{} answered meta.operation {}, not {}",
            answer.rendering(),
            meta["operation"],
            operation.map_or_else(|| "absent".to_string(), |id| format!("{id:?}"))
        ));
    }
    if meta["schemaVersion"] != version {
        out.push(format!(
            "{} answered meta.schemaVersion {}, not {version:?}",
            answer.rendering(),
            meta["schemaVersion"]
        ));
    }
    out
}

/// Fails `id` for each of `problems` and of [`meta_problems`]; `true` when there are none.
fn expect(ctx: &mut Ctx<'_>, id: &'static str, answer: &Answer, mut problems: Vec<String>) -> bool {
    problems.extend(meta_problems(ctx, answer));
    let held = problems.is_empty();
    for problem in problems {
        ctx.fail_at(id, answer, problem);
    }
    ctx.judged(id);
    held
}

/// The probe, or `unprovided` for each of `ids` without one (an L0 tool with no `schema` and a fixture with no probe).
fn probe(ctx: &mut Ctx<'_>, ids: &[&'static str]) -> Option<Probe> {
    if let Some(request) = ctx.probe() {
        return Some(Probe {
            operation: request.operation,
            arguments: request.arguments,
        });
    }
    for id in ids {
        if ctx.runs(id) {
            ctx.unprovided(
                id,
                Detail::new(
                    "missing-fixture-entry",
                    "the fixture names no probe and the tool answers no schema: no route to send the request to",
                ),
            );
        }
    }
    None
}

/// The checks that send raw requests, run before the core checks.
pub fn run(ctx: &mut Ctx<'_>) -> Res<()> {
    let Some(probe) = probe(
        ctx,
        &[
            "L0.http-method",
            "L0.http-media-type",
            "L0.http-query",
            "L0.http-body",
            "L0.http-authentication",
            "L0.http-too-large",
            "L0.http-order",
        ],
    ) else {
        return Ok(());
    };
    let mut singles = Singles::default();
    if ctx.runs("L0.http-method") {
        singles.method = method(ctx, &probe)?;
    }
    if ctx.runs("L0.http-media-type") {
        singles.media = media_type(ctx, &probe)?;
    }
    if ctx.runs("L0.http-query") {
        singles.query = query(ctx, &probe)?;
    }
    if ctx.runs("L0.http-body") {
        singles.not_json = body(ctx, &probe)?;
    }
    if ctx.runs("L0.http-authentication") {
        (singles.credential, singles.caller) = authentication(ctx, &probe)?;
    }
    let max = ctx
        .op(&probe.operation)
        .and_then(|op| op["input"]["maxBytes"].as_u64());
    if ctx.runs("L0.http-too-large") {
        singles.size = too_large(ctx, &probe, max)?;
    }
    if ctx.runs("L0.http-order") {
        order(ctx, &probe, max, &singles)?;
    }
    if ctx.runs("L1.http-request") {
        request(ctx)?;
    }
    Ok(())
}

/// The checks that need the whole catalog, run after the core checks.
pub fn run_after(ctx: &mut Ctx<'_>) -> Res<()> {
    if ctx.runs("L1.http-openapi") {
        openapi(ctx)?;
    }
    if ctx.runs("L2.http-accepted")
        && !ctx
            .operation_ids()
            .iter()
            .any(|id| ctx.op(id).is_some_and(|op| op["async"].is_object()))
    {
        ctx.set("L2.http-accepted", CheckResult::Unsupported);
    }
    if ctx.runs("L2.http-sse") {
        let streams = ctx.operation_ids().iter().any(|id| {
            ctx.op(id).is_some_and(|op| {
                op["outputs"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .any(|output| output["kind"] == "stream")
            })
        });
        if !streams {
            ctx.set("L2.http-sse", CheckResult::Unsupported);
        }
    }
    Ok(())
}

/// `L0.http-method`: a method other than `POST` on an operation route is `405` with `Allow: POST`, `INPUT_INVALID`
/// reason `SYNTAX` at `""`; from L1, a `POST` to `openapi.json` is `405` with `Allow: GET, HEAD` (Table T10 step 1).
fn method(ctx: &mut Ctx<'_>, probe: &Probe) -> Res<bool> {
    const ID: &str = "L0.http-method";
    let mut held = true;
    let mut asked: Vec<(&str, Raw, &[&str])> = vec![
        ("GET", probe.raw(), &["POST"]),
        ("PUT", probe.raw(), &["POST"]),
    ];
    asked[0].1.body.clear();
    asked[0].1.content_type = None;
    if ctx.level >= 1 {
        let mut openapi = probe.raw();
        openapi.target = "/openapi.json".to_string();
        openapi.operation = None;
        asked.push(("POST", openapi, &["GET", "HEAD"]));
    }
    for (method, mut raw, allow) in asked {
        raw.method = method.to_string();
        let answer = send(ctx, &raw)?;
        let mut problems = refusal_problems(&answer, 405, "INPUT_INVALID", &["SYNTAX"]);
        let allowed = header(&answer, "allow")
            .map(|value| value.split(',').map(str::trim).collect::<Vec<_>>());
        if status(&answer) == Some(405) && allowed.as_deref() != Some(allow) {
            problems.push(format!(
                "{} answered 405 with Allow {:?}, not {}",
                answer.rendering(),
                header(&answer, "allow"),
                allow.join(", ")
            ));
        }
        held &= expect(ctx, ID, &answer, problems);
    }
    Ok(held)
}

/// `L0.http-media-type`: a request with a body that is not `application/json` is `415`, `INPUT_INVALID` reason `SYNTAX`
/// at `""` (Table T10 step 2); a body of no declared length (`Transfer-Encoding`) is a body, even an empty one.
fn media_type(ctx: &mut Ctx<'_>, probe: &Probe) -> Res<bool> {
    const ID: &str = "L0.http-media-type";
    let mut raw = probe.raw();
    raw.content_type = Some("text/plain".to_string());
    let answer = send(ctx, &raw)?;
    let problems = refusal_problems(&answer, 415, "INPUT_INVALID", &["SYNTAX"]);
    let held = expect(ctx, ID, &answer, problems);
    let mut chunked = probe.raw();
    chunked.content_type = None;
    chunked.body.clear();
    chunked.chunked = true;
    let answer = send(ctx, &chunked)?;
    let problems = refusal_problems(&answer, 415, "INPUT_INVALID", &["SYNTAX"])
        .into_iter()
        .map(|problem| format!("an empty chunked body without Content-Type: {problem}"))
        .collect();
    expect(ctx, ID, &answer, problems);
    Ok(held)
}

/// `L0.http-query`: a query string on an operation route is `400`, `INPUT_INVALID` reason `SYNTAX` at `""` (Table T10
/// step 3).
fn query(ctx: &mut Ctx<'_>, probe: &Probe) -> Res<bool> {
    const ID: &str = "L0.http-query";
    let mut raw = probe.raw();
    raw.target.push_str("?atipCheck=1");
    let answer = send(ctx, &raw)?;
    let problems = refusal_problems(&answer, 400, "INPUT_INVALID", &["SYNTAX"]);
    Ok(expect(ctx, ID, &answer, problems))
}

/// `L0.http-body`: a body that is not JSON is `NOT_JSON`, one that is JSON and not an object `NOT_OBJECT`, both `400`
/// at `""` (Table T10 step 8). `true` when the first held.
fn body(ctx: &mut Ctx<'_>, probe: &Probe) -> Res<bool> {
    const ID: &str = "L0.http-body";
    let not_json = send(ctx, &Raw::post(&probe.operation, &b"{\"atipCheck\":"[..]))?;
    let problems = refusal_problems(&not_json, 400, "INPUT_INVALID", &["NOT_JSON"]);
    let held = expect(ctx, ID, &not_json, problems);
    let not_object = send(ctx, &Raw::post(&probe.operation, &b"[1]"[..]))?;
    let problems = refusal_problems(&not_object, 400, "INPUT_INVALID", &["NOT_OBJECT"]);
    expect(ctx, ID, &not_object, problems);
    Ok(held)
}

/// The `meta` of `answer`'s envelope without its `x-` members, which are the deployment's to vary.
fn without_extensions(answer: &Answer) -> Option<Value> {
    let mut envelope = answer.envelope()?.clone();
    if let Some(meta) = envelope.get_mut("meta").and_then(Value::as_object_mut) {
        meta.retain(|name, _| !name.starts_with("x-"));
    }
    Some(envelope)
}

/// What differs between the `401` of a closed operation `id` and the `401` of an unknown route, both without a
/// credential: status, `Content-Type`, `WWW-Authenticate` and envelope, apart from the `x-` members of `meta` (Table T10).
fn alike_problems(closed: &Answer, unknown: &Answer, id: &str) -> Vec<String> {
    let (Some(closed_response), Some(unknown_response)) = (
        closed
            .http()
            .and_then(|exchange| exchange.response.as_ref()),
        unknown
            .http()
            .and_then(|exchange| exchange.response.as_ref()),
    ) else {
        return Vec::new();
    };
    if closed_response.status != 401 || unknown_response.status != 401 {
        return Vec::new();
    }
    let mut out = Vec::new();
    for header in ["content-type", "www-authenticate"] {
        if closed_response.header(header) != unknown_response.header(header) {
            out.push(format!(
                "the 401 of {id} without a credential has {header} {:?}, the 401 of an unknown route {:?}: they answer alike",
                closed_response.header(header),
                unknown_response.header(header)
            ));
        }
    }
    if without_extensions(closed) != without_extensions(unknown) {
        out.push(format!(
            "the 401 of {id} without a credential differs from the 401 of an unknown route in its envelope (apart from x- members of meta): they answer alike, naming no operation"
        ));
    }
    out
}

/// What is wrong with the `WWW-Authenticate` `challenge` of a `401` (RFC 6750 section 3): none at all; a Bearer challenge
/// with no auth-param, with an `error` for a request that presented no credential (`MISSING`), or without
/// `error="invalid_token"` for one that presented an invalid or expired credential. Another scheme is not judged.
fn challenge_problems(answer: &Answer, challenge: Option<&str>) -> Vec<String> {
    let Some(challenge) = challenge else {
        return vec![format!(
            "{} answered 401 without WWW-Authenticate",
            answer.rendering()
        )];
    };
    let (scheme, params) = challenge
        .trim()
        .split_once(char::is_whitespace)
        .unwrap_or((challenge.trim(), ""));
    if !scheme.eq_ignore_ascii_case("bearer") {
        return Vec::new();
    }
    let error = params.split(',').find_map(|param| {
        let (name, value) = param.split_once('=')?;
        name.trim()
            .eq_ignore_ascii_case("error")
            .then(|| value.trim().trim_matches('"'))
    });
    let rendering = answer.rendering();
    if params.trim().is_empty() {
        return vec![format!(
            "{rendering} answered the bare challenge {challenge:?}: a Bearer challenge carries at least a realm (RFC 6750 section 3)"
        )];
    }
    match (answer.reason(), error) {
        (Some("MISSING"), Some(error)) => vec![format!(
            "{rendering} answered {challenge:?} with error={error:?} for a request with no credential: no error attribute then (RFC 6750 section 3.1)"
        )],
        (Some("INVALID" | "EXPIRED"), error) if error != Some("invalid_token") => vec![format!(
            "{rendering} answered {challenge:?} for an invalid credential: error=\"invalid_token\" (RFC 6750 section 3.1)"
        )],
        _ => Vec::new(),
    }
}

/// `L0.http-authentication`: with the fixture's credential made invalid, the probe is `401` with
/// `AUTHENTICATION_REQUIRED`, reason `INVALID` or `EXPIRED`; without a credential an operation the fixture does not
/// list as open is `401`, reason `MISSING`, an open one is not refused for want of one, and an unknown route is `401`
/// where any operation requires a caller (Table T10 steps 4 to 6). `GET openapi.json` with the invalid credential is
/// `401` too, and without one answers where `schema` does (HTTP binding 5.2.2). Every `401` carries `WWW-Authenticate`
/// ([`judge`]). Without credentials in the fixture the deployment takes none, which no catalog says: `unsupported`.
/// The steps that held: the invalid credential, and the probe without one.
fn authentication(ctx: &mut Ctx<'_>, probe: &Probe) -> Res<(bool, bool)> {
    const ID: &str = "L0.http-authentication";
    if !ctx.http().has_credentials() {
        ctx.set(ID, CheckResult::Unsupported);
        ctx.note(
            ID,
            "the fixture's serve entry gives no credentials: the deployment takes none",
        );
        return Ok((false, false));
    }
    let open: Vec<String> = ctx.http().open().to_vec();
    let mut invalid = probe.raw();
    invalid.credential = Credential::Invalid;
    let answer = send(ctx, &invalid)?;
    let problems = refusal_problems(
        &answer,
        401,
        "AUTHENTICATION_REQUIRED",
        &["INVALID", "EXPIRED"],
    );
    let credential = expect(ctx, ID, &answer, problems);
    let mut anonymous = probe.raw();
    anonymous.credential = Credential::Absent;
    let answer = send(ctx, &anonymous)?;
    let probe_open = open.contains(&probe.operation);
    let caller = if probe_open {
        let problems = if answer.code() == Some("AUTHENTICATION_REQUIRED") {
            vec![format!(
                "{} is open as the fixture says and answered {} without a credential",
                probe.operation,
                answer.outcome_words()
            )]
        } else {
            Vec::new()
        };
        expect(ctx, ID, &answer, problems)
    } else {
        let problems = refusal_problems(&answer, 401, "AUTHENTICATION_REQUIRED", &["MISSING"]);
        expect(ctx, ID, &answer, problems)
    };
    for id in &open {
        if *id == probe.operation {
            continue;
        }
        let mut raw = Raw::post(id, &b"{}"[..]);
        raw.credential = Credential::Absent;
        let answer = send(ctx, &raw)?;
        if answer.code() == Some("AUTHENTICATION_REQUIRED") {
            ctx.fail_at(
                ID,
                &answer,
                format!(
                    "{id} is open as the fixture says and answered {} without a credential",
                    answer.outcome_words()
                ),
            );
        }
    }
    let closed = !probe_open || ctx.operation_ids().iter().any(|id| !open.contains(id));
    let mut unknown = Raw::post("nosuch_xyz", &b"{}"[..]);
    unknown.credential = Credential::Absent;
    unknown.operation = None;
    let answer = send(ctx, &unknown)?;
    let problems = if closed {
        refusal_problems(&answer, 401, "AUTHENTICATION_REQUIRED", &["MISSING"])
    } else {
        refusal_problems(&answer, 404, "OPERATION_NOT_FOUND", &[])
    };
    expect(ctx, ID, &answer, problems);
    // A closed operation answers a request without a credential as an unknown route does, so that the answer tells
    // nothing of which routes exist (Table T10 steps 5 and 6).
    let closed_id = if probe_open {
        ctx.operation_ids()
            .into_iter()
            .find(|id| !open.contains(id))
    } else {
        Some(probe.operation.clone())
    };
    if let Some(id) = closed_id.filter(|_| closed) {
        let mut raw = Raw::post(&id, &b"{}"[..]);
        raw.credential = Credential::Absent;
        let refused = send(ctx, &raw)?;
        let problems = alike_problems(&refused, &answer, &id);
        expect(ctx, ID, &refused, problems);
    }
    // The discovery routes: an invalid credential is refused there too, and a request without one answers where `schema`
    // does (HTTP binding 5.2.2).
    let discovery = |credential: Credential| Raw {
        method: "GET".to_string(),
        target: "/openapi.json".to_string(),
        content_type: None,
        body: Vec::new(),
        declared: None,
        chunked: false,
        credential,
        limit: None,
        operation: None,
    };
    let state = state(ctx);
    let answer = ctx
        .http()
        .send_raw(&discovery(Credential::Invalid), state)?;
    if status(&answer) != Some(200) {
        ctx.seen(&answer);
    }
    let problems = refusal_problems(
        &answer,
        401,
        "AUTHENTICATION_REQUIRED",
        &["INVALID", "EXPIRED"],
    );
    expect(ctx, ID, &answer, problems);
    let answer = ctx.http().send_raw(&discovery(Credential::Absent), state)?;
    let problems = if open.iter().any(|id| id == "schema") {
        if status(&answer) == Some(200) {
            Vec::new()
        } else {
            ctx.seen(&answer);
            vec![format!(
                "GET openapi.json without a credential answered {} although schema is open: discovery is open where schema is",
                answer.outcome_words()
            )]
        }
    } else {
        ctx.seen(&answer);
        refusal_problems(&answer, 401, "AUTHENTICATION_REQUIRED", &["MISSING"])
    };
    expect(ctx, ID, &answer, problems);
    Ok((credential, caller && !probe_open))
}

/// A JSON object of exactly `length` bytes (at least 18), or the same bytes after `{` when `json` is false.
fn padded(length: u64, json: bool) -> Vec<u8> {
    let length = usize::try_from(length).unwrap_or(usize::MAX);
    let frame = r#"{"atipCheck":""}"#.len();
    let mut text = format!(
        r#"{{"atipCheck":"{}"}}"#,
        "x".repeat(length.saturating_sub(frame))
    );
    if !json {
        text.replace_range(text.len() - 1.., "x");
    }
    text.into_bytes()
}

/// `L0.http-too-large`: a body of `input.maxBytes` + 1 bytes is `413` with `INPUT_TOO_LARGE`, reason `TOO_MANY_BYTES`,
/// at `""`, and so is a request whose `Content-Length` says so before any of the body is sent, and one whose body has no
/// length (chunked) and is longer than the bound (core 14.5, Table T10 step 7); each carries `Connection: close`.
/// `true` when the first held.
fn too_large(ctx: &mut Ctx<'_>, probe: &Probe, max: Option<u64>) -> Res<bool> {
    const ID: &str = "L0.http-too-large";
    let Some(max) = max else {
        ctx.unprovided(
            ID,
            Detail::new(
                "missing-fixture-entry",
                format!(
                    "{} has no operation document with input.maxBytes",
                    probe.operation
                ),
            ),
        );
        return Ok(false);
    };
    let mut chunked = Raw::post(&probe.operation, padded(max + 1, true));
    chunked.chunked = true;
    let mut declared = probe.raw();
    declared.body.clear();
    declared.declared = Some(max + 1);
    declared.limit = Some(BEFORE_THE_BODY.min(ctx.http().timeout()));
    let mut held = true;
    for (what, raw) in [
        (
            "a body of input.maxBytes + 1 bytes",
            Raw::post(&probe.operation, padded(max + 1, true)),
        ),
        ("a chunked body of input.maxBytes + 1 bytes", chunked),
        ("a Content-Length over input.maxBytes", declared),
    ] {
        let answer = send(ctx, &raw)?;
        let mut problems = refusal_problems(&answer, 413, "INPUT_TOO_LARGE", &["TOO_MANY_BYTES"]);
        if status(&answer).is_none() && raw.declared.is_some() {
            problems = vec![format!(
                "a Content-Length of {} over input.maxBytes {max} got no answer within {} s with no body sent: the server waits for a body it must refuse before reading",
                max + 1,
                BEFORE_THE_BODY.as_secs()
            )];
        } else if status(&answer) == Some(413)
            && !header(&answer, "connection")
                .is_some_and(|value| value.eq_ignore_ascii_case("close"))
        {
            problems.push(format!(
                "{} answered 413 without Connection: close, the body is not read to its end",
                answer.rendering()
            ));
        }
        let ok = expect(
            ctx,
            ID,
            &answer,
            problems
                .into_iter()
                .map(|problem| format!("{what}: {problem}"))
                .collect(),
        );
        if what.starts_with("a body") {
            held = ok;
        }
    }
    Ok(held)
}

/// `L0.http-order`: a request with two faults is answered for the earlier step of Table T10: the method before the
/// media type, the media type before the query string, the query string before the credential, an invalid credential
/// before the route, a missing caller before the size, the size before the body. A pair is judged where each fault alone
/// was answered as the table says.
fn order(ctx: &mut Ctx<'_>, probe: &Probe, max: Option<u64>, singles: &Singles) -> Res<()> {
    const ID: &str = "L0.http-order";
    let credentials = ctx.http().has_credentials();
    let mut pairs: Vec<(&str, Raw, u16, &str, &[&str])> = Vec::new();
    if singles.method && singles.media {
        let mut raw = probe.raw();
        raw.method = "PUT".to_string();
        raw.content_type = Some("text/plain".to_string());
        pairs.push((
            "the method before the media type",
            raw,
            405,
            "INPUT_INVALID",
            &["SYNTAX"],
        ));
    }
    if singles.media && singles.query {
        let mut raw = probe.raw();
        raw.content_type = Some("text/plain".to_string());
        raw.target.push_str("?atipCheck=1");
        pairs.push((
            "the media type before the query string",
            raw,
            415,
            "INPUT_INVALID",
            &["SYNTAX"],
        ));
    }
    if credentials && singles.query && singles.credential {
        let mut raw = probe.raw();
        raw.target.push_str("?atipCheck=1");
        raw.credential = Credential::Invalid;
        pairs.push((
            "the query string before the credential",
            raw,
            400,
            "INPUT_INVALID",
            &["SYNTAX"],
        ));
    }
    if credentials && singles.credential {
        let mut raw = Raw::post("nosuch_xyz", &b"{}"[..]);
        raw.operation = None;
        raw.credential = Credential::Invalid;
        pairs.push((
            "an invalid credential before the route",
            raw,
            401,
            "AUTHENTICATION_REQUIRED",
            &["INVALID", "EXPIRED"],
        ));
    }
    if let Some(max) = max {
        if credentials && singles.caller && singles.size {
            let mut raw = Raw::post(&probe.operation, padded(max + 1, true));
            raw.credential = Credential::Absent;
            pairs.push((
                "a missing caller before the size",
                raw,
                401,
                "AUTHENTICATION_REQUIRED",
                &["MISSING"],
            ));
        }
        if !credentials && singles.query && singles.size {
            let mut raw = Raw::post(&probe.operation, padded(max + 1, true));
            raw.target.push_str("?atipCheck=1");
            pairs.push((
                "the query string before the size",
                raw,
                400,
                "INPUT_INVALID",
                &["SYNTAX"],
            ));
        }
        if singles.size && singles.not_json {
            let raw = Raw::post(&probe.operation, padded(max + 1, false));
            pairs.push((
                "the size before the body",
                raw,
                413,
                "INPUT_TOO_LARGE",
                &["TOO_MANY_BYTES"],
            ));
        }
    }
    if pairs.is_empty() {
        ctx.note(ID, "no pair of faults whose single steps both held");
    }
    for (what, raw, want, code, reasons) in pairs {
        let answer = send(ctx, &raw)?;
        let problems: Vec<String> = refusal_problems(&answer, want, code, reasons)
            .into_iter()
            .map(|problem| format!("{what}: {problem}"))
            .collect();
        expect(ctx, ID, &answer, problems);
    }
    Ok(())
}

/// `L1.http-request`: an empty body without `Content-Type` is the empty input document, so is an empty chunked body of
/// `application/json`, and a `charset` parameter of `application/json` is accepted: `schema` answers its tree each way
/// (HTTP binding 2.2.2).
fn request(ctx: &mut Ctx<'_>) -> Res<()> {
    const ID: &str = "L1.http-request";
    let tree = ctx.catalog.as_ref().map(|catalog| catalog.tree.clone());
    let mut empty = Raw::post("schema", Vec::new());
    empty.content_type = None;
    let mut empty_chunked = Raw::post("schema", Vec::new());
    empty_chunked.chunked = true;
    let mut charset = Raw::post("schema", &b"{}"[..]);
    charset.content_type = Some("application/json; charset=utf-8".to_string());
    for (what, raw) in [
        ("an empty body without Content-Type", empty),
        ("an empty chunked body of application/json", empty_chunked),
        ("a body of application/json; charset=utf-8", charset),
    ] {
        let answer = send(ctx, &raw)?;
        let held =
            answer.succeeded() && tree.as_ref().is_none_or(|tree| answer.data() == Some(tree));
        let problems = if held {
            Vec::new()
        } else {
            vec![format!(
                "schema with {what} answered {}, not the tree it answers to {{}}",
                answer.outcome_words()
            )]
        };
        expect(ctx, ID, &answer, problems);
    }
    Ok(())
}

/// `L1.http-openapi`: `GET {base}/openapi.json` answers `200`, `application/json`, the document derived from the
/// catalog the `schema` answers make (HTTP binding 5.2, `atip::catalog::Catalog::openapi`).
fn openapi(ctx: &mut Ctx<'_>) -> Res<()> {
    const ID: &str = "L1.http-openapi";
    let Some(catalog) = ctx.catalog.clone() else {
        return Ok(());
    };
    let raw = Raw {
        method: "GET".to_string(),
        target: "/openapi.json".to_string(),
        content_type: None,
        body: Vec::new(),
        declared: None,
        chunked: false,
        credential: Credential::Valid,
        limit: None,
        operation: None,
    };
    let state = state(ctx);
    // The derived document is no envelope: the answer is judged here and joins no other check.
    let answer = ctx.http().send_raw(&raw, state)?;
    let Some(response) = answer
        .http()
        .and_then(|exchange| exchange.response.as_ref())
    else {
        ctx.fail_at(
            ID,
            &answer,
            format!("GET openapi.json answered {}", answer.outcome_words()),
        );
        return Ok(());
    };
    if response.status != 200 {
        ctx.fail_at(
            ID,
            &answer,
            format!("GET openapi.json answered status {}", response.status),
        );
        return Ok(());
    }
    if response.media_type().as_deref() != Some(atip::http::JSON) {
        ctx.fail_at(
            ID,
            &answer,
            format!(
                "openapi.json has Content-Type {:?}, not application/json",
                response.header("content-type")
            ),
        );
    }
    let derived = catalog.openapi();
    match serde_json::from_slice::<Value>(&response.body) {
        Ok(served) if served == derived => {}
        Ok(served) => {
            let mut differences = std::collections::BTreeSet::new();
            super::cli::differences(&served, &derived, "", &mut differences);
            let shown: Vec<String> = differences.into_iter().take(5).collect();
            ctx.fail_at(
                ID,
                &answer,
                format!(
                    "openapi.json differs from the document the catalog derives at {}",
                    shown.join(", ")
                ),
            );
        }
        Err(error) => ctx.fail_at(ID, &answer, format!("openapi.json is not JSON: {error}")),
    }
    // A discovery route answers whatever its query string, and `HEAD` the same status and headers without a body.
    for (what, method, target) in [
        (
            "GET with a query string",
            "GET",
            "/openapi.json?atipCheck=1",
        ),
        ("HEAD", "HEAD", "/openapi.json"),
    ] {
        let mut variant = raw.clone();
        variant.method = method.to_string();
        variant.target = target.to_string();
        let answer = ctx.http().send_raw(&variant, state)?;
        let Some(response) = answer
            .http()
            .and_then(|exchange| exchange.response.as_ref())
        else {
            ctx.fail_at(
                ID,
                &answer,
                format!("{what} of openapi.json answered {}", answer.outcome_words()),
            );
            continue;
        };
        let mut problems = Vec::new();
        if response.status != 200 {
            problems.push(format!("answered status {}, not 200", response.status));
        }
        if response.media_type().as_deref() != Some(atip::http::JSON) {
            problems.push(format!(
                "has Content-Type {:?}, not application/json",
                response.header("content-type")
            ));
        }
        if method == "HEAD" {
            if !response.body.is_empty() {
                problems
                    .push("sent a body: HEAD answers the headers of GET and no body".to_string());
            }
        } else if serde_json::from_slice::<Value>(&response.body)
            .ok()
            .as_ref()
            != Some(&derived)
        {
            problems.push("differs from the document the catalog derives".to_string());
        }
        for problem in problems {
            ctx.fail_at(ID, &answer, format!("{what} of openapi.json {problem}"));
        }
    }
    ctx.judged(ID);
    Ok(())
}

/// The checks of the HTTP binding over every answer of the run: the status of Table T3 (`L0.http-status`, a success of
/// accepted work `L2.http-accepted`), `Content-Type: application/json` (`L0.http-content-type`), `WWW-Authenticate` on
/// a `401` (`L0.http-authentication`), and the framing of an event stream (`L2.http-sse`).
pub fn judge(ctx: &mut Ctx<'_>, answer: &Answer) {
    let Some(exchange) = answer.http() else {
        return;
    };
    let Some(response) = &exchange.response else {
        return;
    };
    if response.is_event_stream() {
        if ctx.runs("L2.http-sse") {
            sse(ctx, answer, response);
        }
        return;
    }
    if ctx.runs("L0.http-content-type") {
        if response.media_type().as_deref() != Some(atip::http::JSON) {
            ctx.fail_at(
                "L0.http-content-type",
                answer,
                format!(
                    "{} answered Content-Type {:?}, not application/json",
                    answer.rendering(),
                    response.header("content-type")
                ),
            );
        }
        ctx.judged("L0.http-content-type");
    }
    if answer.code() == Some("AUTHENTICATION_REQUIRED")
        && response.status == 401
        && ctx.runs("L0.http-authentication")
    {
        for problem in challenge_problems(answer, response.header("www-authenticate")) {
            ctx.fail_at("L0.http-authentication", answer, problem);
        }
    }
    if !exchange.rendered {
        return;
    }
    let Some(envelope) = answer.envelope() else {
        return;
    };
    let accepted = answer
        .operation
        .as_deref()
        .and_then(|id| ctx.op(id))
        .is_some_and(|op| op["async"].is_object());
    let status = response.status;
    if envelope["ok"] == true && matches!(status, 200..=299) {
        if accepted {
            if ctx.runs("L2.http-accepted") {
                let mut problems = Vec::new();
                if status != 202 {
                    problems.push(format!(
                        "{} accepted work and answered {status}, not 202",
                        answer.rendering()
                    ));
                }
                if response.header("location").is_some() {
                    problems.push(format!(
                        "{} answered accepted work with a Location header: the monitor is a POST",
                        answer.rendering()
                    ));
                }
                expect(ctx, "L2.http-accepted", answer, problems);
            }
        } else if status != 200 && ctx.runs("L0.http-status") {
            ctx.fail_at(
                "L0.http-status",
                answer,
                format!(
                    "{} succeeded with status {status}, not 200",
                    answer.rendering()
                ),
            );
        }
    }
    if envelope["ok"] == false && (400..600).contains(&status) && ctx.runs("L0.http-status") {
        let code = envelope["error"]["code"].as_str().unwrap_or_default();
        let want = atip::http_status(code);
        if status != want {
            ctx.fail_at(
                "L0.http-status",
                answer,
                format!(
                    "{} answered {code} with status {status}: Table T3 makes it {want}",
                    answer.rendering()
                ),
            );
        }
    }
    ctx.judged("L0.http-status");
}

/// `L2.http-sse`, for one event-stream response: status `200`, the answer of an operation with a stream output and no
/// refusal before the stream; each event one `event:` line naming the line's `type` and one `data:` line of JSON, no
/// other field, ended by a blank line (HTTP binding 6). That the JSON is compact is `L0.compact`'s.
fn sse(ctx: &mut Ctx<'_>, answer: &Answer, response: &wire::Response) {
    const ID: &str = "L2.http-sse";
    let mut problems = Vec::new();
    if response.status != 200 {
        problems.push(format!(
            "an event stream answered status {}, not 200",
            response.status
        ));
    }
    let streams = answer
        .operation
        .as_deref()
        .and_then(|id| ctx.op(id))
        .is_some_and(|op| {
            op["outputs"]
                .as_array()
                .into_iter()
                .flatten()
                .any(|output| output["kind"] == "stream")
        });
    if answer.operation.is_some() && !streams {
        problems.push("an operation without a stream output answered an event stream".to_string());
    }
    if !answer.is_stream() && answer.refused() {
        problems.push(format!(
            "a refusal before the stream ({}) came as an event stream, not as a JSON failure with its status",
            answer.outcome_words()
        ));
    }
    let (events, ended) = wire::events(&response.body);
    if response.complete && !ended {
        problems.push("the event stream does not end with a blank line".to_string());
    }
    for (at, event) in events.iter().enumerate() {
        let names = event.field("event");
        let data = event.field("data");
        let others: Vec<&String> = event
            .lines
            .iter()
            .filter(|line| !line.starts_with("event:") && !line.starts_with("data:"))
            .collect();
        if !others.is_empty() {
            problems.push(format!(
                "event {at} has lines other than event: and data: {others:?}"
            ));
        }
        if names.len() != 1 || data.len() != 1 {
            problems.push(format!(
                "event {at} has {} event: and {} data: lines, not one of each",
                names.len(),
                data.len()
            ));
            continue;
        }
        match serde_json::from_str::<Value>(data[0]) {
            Ok(line) => {
                if line["type"] != json!(names[0]) {
                    problems.push(format!(
                        "event {at} is named {} and its line's type is {}",
                        names[0], line["type"]
                    ));
                }
            }
            Err(error) => problems.push(format!("event {at}'s data is not JSON: {error}")),
        }
    }
    expect(ctx, ID, answer, problems);
}

#[cfg(test)]
mod tests {
    use super::padded;

    #[test]
    fn a_padded_body_has_the_length_asked_for() {
        assert_eq!(padded(4097, true).len(), 4097);
        serde_json::from_slice::<serde_json::Value>(&padded(100, true)).expect("JSON");
        assert_eq!(padded(100, false).len(), 100);
        serde_json::from_slice::<serde_json::Value>(&padded(100, false)).expect_err("not JSON");
    }
}
