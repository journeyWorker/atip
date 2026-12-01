//! The fake tool's HTTP binding: `fake serve` listens on the loopback interface under the base `/fake` and serves the
//! same operations, on the same state (the working directory), with the `atip` crate's HTTP adapter (`atip::http`): the
//! order of Table T10, the statuses of Table T3, event streams, and `openapi.json`. `FAKE_TOKEN` in the environment
//! makes it take `Authorization: Bearer <token>` on every route, the discovery routes included; `schema`, `skills_show`
//! and the discovery routes answer without one. Each seed named `http…`
//! breaks one rule of the binding.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{Shutdown, TcpListener, TcpStream};
use std::sync::LazyLock;
use std::time::Duration;

use serde_json::{json, Value};

use atip::http::{Access, Head, Refusal, Route};
use atip::{Binding, Catalog, Envelope};

use crate::{failure, meta, outgoing, run, seeded, Reply, DESCRIBED, ERRORS, TOOL};

/// The base every route of the fake hangs under.
pub const BASE: &str = "/fake";

/// The operations that answer a request without a caller.
const OPEN: [&str; 2] = ["schema", "skills_show"];

/// The catalog the HTTP binding serves (core 12.2.2).
pub static CATALOG: LazyLock<Catalog> =
    LazyLock::new(|| DESCRIBED.catalog.project(Binding::Http, false));

/// Serves every connection of `listener` on a thread of its own, until the process is signalled.
pub fn serve(listener: &TcpListener) {
    for stream in listener.incoming().flatten() {
        std::thread::spawn(move || answer(stream));
    }
}

/// A request's head as read from the connection.
struct Received {
    method: String,
    target: String,
    headers: Vec<(String, String)>,
}

impl Received {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(header, _)| header == name)
            .map(|(_, value)| value.as_str())
    }
}

fn read_head(reader: &mut BufReader<TcpStream>) -> Option<Received> {
    let mut line = String::new();
    reader.read_line(&mut line).ok()?;
    let mut words = line.split_whitespace();
    let method = words.next()?.to_string();
    let target = words.next()?.to_string();
    let mut headers = Vec::new();
    loop {
        let mut line = String::new();
        if reader.read_line(&mut line).ok()? == 0 {
            return None;
        }
        let line = line.trim_end();
        if line.is_empty() {
            break;
        }
        if let Some((name, value)) = line.split_once(':') {
            headers.push((name.trim().to_ascii_lowercase(), value.trim().to_string()));
        }
    }
    Some(Received {
        method,
        target,
        headers,
    })
}

/// What one request is answered with.
enum Answer {
    Json(u16, Value, Vec<(&'static str, String)>),
    Events(Vec<Value>),
}

fn reason_phrase(status: u16) -> &'static str {
    match status {
        200 => "OK",
        202 => "Accepted",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        409 => "Conflict",
        413 => "Content Too Large",
        415 => "Unsupported Media Type",
        501 => "Not Implemented",
        503 => "Service Unavailable",
        504 => "Gateway Timeout",
        _ => "Internal Server Error",
    }
}

/// Writes `answer`; to a `HEAD` request the headers of the answer to a `GET` and no body (RFC 9110 9.3.2).
fn write(stream: &mut TcpStream, answer: Answer, head_request: bool) {
    let (status, mut headers, body) = match answer {
        Answer::Json(status, body, headers) => {
            let text = atip::line(&body);
            (status, headers, text.into_bytes())
        }
        Answer::Events(lines) => {
            let mut body = String::new();
            for (at, line) in lines.iter().enumerate() {
                if seeded("httpSseId") {
                    body.push_str(&format!("id: {at}\n"));
                }
                body.push_str(&atip::http::sse_event(line));
            }
            (
                200,
                vec![("content-type", atip::http::EVENT_STREAM.to_string())],
                body.into_bytes(),
            )
        }
    };
    if !headers.iter().any(|(name, _)| *name == "content-type") {
        headers.insert(0, ("content-type", atip::http::JSON.to_string()));
    }
    let mut head = format!("HTTP/1.1 {status} {}\r\n", reason_phrase(status));
    for (name, value) in &headers {
        head.push_str(&format!("{name}: {value}\r\n"));
    }
    head.push_str(&format!(
        "content-length: {}\r\nconnection: close\r\n\r\n",
        body.len()
    ));
    let _written = stream
        .write_all(head.as_bytes())
        .and_then(|()| {
            if head_request {
                Ok(())
            } else {
                stream.write_all(&body)
            }
        })
        .and_then(|()| stream.flush());
    // What the client sent and the fake did not read is drained, so that closing sends no reset before the answer.
    let _shut = stream.shutdown(Shutdown::Write);
    let _limited = stream.set_read_timeout(Some(Duration::from_millis(200)));
    let mut sink = [0u8; 8192];
    while matches!(stream.read(&mut sink), Ok(read) if read > 0) {}
}

/// The `WWW-Authenticate` challenge of a `401` (RFC 6750 section 3): a realm; no `error` for a request without a
/// credential, `invalid_token` for an invalid or expired one.
fn challenge(reason: Option<&str>) -> String {
    if seeded("httpBareChallenge") {
        return "Bearer".to_string();
    }
    let invalid = matches!(reason, Some("INVALID" | "EXPIRED"))
        || (reason == Some("MISSING") && seeded("httpMissingChallengeError"));
    if invalid {
        format!("Bearer realm=\"{TOOL}\", error=\"invalid_token\"")
    } else {
        format!("Bearer realm=\"{TOOL}\"")
    }
}

/// The answer of a refusal before the operation ran.
fn refused(refusal: Refusal) -> Answer {
    let mut headers = Vec::new();
    if let Some(allow) = refusal.allow.filter(|_| !seeded("httpNoAllow")) {
        headers.push(("allow", allow.to_string()));
    }
    if refusal.status == 401 && !seeded("httpNoChallenge") {
        headers.push(("www-authenticate", challenge(refusal.error.reason_name())));
    }
    let Reply::One(envelope) = failure(refusal.operation.as_deref(), refusal.error) else {
        unreachable!("a failure is one envelope")
    };
    let mut answer = envelope_answer(&envelope, false);
    if let Answer::Json(status, _, extra) = &mut answer {
        *status = refusal.status;
        extra.extend(headers);
    }
    answer
}

/// The answer of an envelope: the status of Table T3 (202 for accepted work), and the seeds that change it.
fn envelope_answer(envelope: &Envelope, accepted: bool) -> Answer {
    let value = outgoing(envelope);
    let code = value["error"]["code"]
        .as_str()
        .unwrap_or_default()
        .to_string();
    let mut status = envelope.http_status(accepted);
    if seeded("httpStaleStatus400") && code == "PLAN_STALE" {
        status = 400;
    }
    if seeded("httpAccepted200") && status == 202 {
        status = 200;
    }
    if seeded("httpRefusalOk") && value["error"]["reason"] == "UNKNOWN_ARGUMENT" {
        status = 200;
    }
    let mut headers = Vec::new();
    if seeded("httpTextContentType") && code == "OPERATION_NOT_FOUND" {
        headers.push(("content-type", "text/plain".to_string()));
    }
    if status == 401 && !seeded("httpNoChallenge") {
        headers.push((
            "www-authenticate",
            challenge(value["error"]["reason"].as_str()),
        ));
    }
    Answer::Json(status, value, headers)
}

fn answer(stream: TcpStream) {
    let Ok(reading) = stream.try_clone() else {
        return;
    };
    let mut reader = BufReader::new(reading);
    let Some(received) = read_head(&mut reader) else {
        return;
    };
    let mut writer = stream;
    let answered = process(&received, &mut reader);
    write(&mut writer, answered, received.method == "HEAD");
}

/// The body of a request: `length` bytes when it declares them, else the chunks of a `Transfer-Encoding: chunked` body;
/// at most `limit` bytes either way, the rest is left unread.
fn read_body(reader: &mut BufReader<TcpStream>, length: u64, chunked: bool, limit: u64) -> Vec<u8> {
    let mut body = Vec::new();
    if !chunked {
        let _read = reader.take(length.min(limit)).read_to_end(&mut body);
        return body;
    }
    loop {
        let mut line = String::new();
        if reader.read_line(&mut line).unwrap_or(0) == 0 {
            break;
        }
        let size = line.trim().split(';').next().unwrap_or_default();
        let Ok(size) = u64::from_str_radix(size, 16) else {
            break;
        };
        if size == 0 {
            break;
        }
        let kept = u64::try_from(body.len()).unwrap_or(u64::MAX);
        let want = size.min(limit.saturating_sub(kept));
        let _read = Read::by_ref(reader).take(want).read_to_end(&mut body);
        if u64::try_from(body.len()).unwrap_or(u64::MAX) >= limit {
            break;
        }
        let mut end = [0u8; 2];
        if reader.read_exact(&mut end).is_err() {
            break;
        }
    }
    body
}

/// One request, in the order of Table T10.
fn process(received: &Received, reader: &mut BufReader<TcpStream>) -> Answer {
    let catalog = &*CATALOG;
    let (path, query) = atip::http::split_target(&received.target);
    let length = received
        .header("content-length")
        .and_then(|length| length.parse::<u64>().ok())
        .unwrap_or(0);
    let chunked = received.header("transfer-encoding").is_some();
    let content_type = received.header("content-type");
    let mut head = Head {
        method: &received.method,
        path,
        query,
        content_type,
        length,
        transfer_encoding: chunked,
    };
    if seeded("httpHeadRefused") && head.method == "HEAD" {
        head.method = "PUT";
    }
    if seeded("httpMediaIgnored") {
        head.content_type = Some(atip::http::JSON);
    }
    if seeded("httpQueryIgnored") {
        head.query = "";
    }
    if seeded("httpOrderSwapped") && head.method == "POST" && !head.query.is_empty() {
        return refused(Refusal {
            status: 400,
            allow: None,
            close: false,
            operation: None,
            error: atip::HttpFraming::QueryString.error("no argument travels in the URL"),
        });
    }
    let route = match atip::http::frame(BASE, &head) {
        Ok(route) => route,
        Err(refusal) => return refused(refusal),
    };
    let token = std::env::var("FAKE_TOKEN").ok();
    let open = |id: &str| token.is_none() || OPEN.contains(&id);
    let caller = match (&token, received.header("authorization")) {
        (Some(token), Some(credential)) => {
            let discovering = matches!(route, Route::OpenApi | Route::ApiCatalog);
            if credential != format!("Bearer {token}")
                && !(discovering && seeded("httpDiscoveryOpen"))
            {
                return refused(Refusal::unauthenticated(
                    "INVALID",
                    "the bearer token is not the one fake issued",
                ));
            }
            true
        }
        _ => false,
    };
    let access = Access {
        caller,
        open: &open,
    };
    if matches!(route, Route::OpenApi | Route::ApiCatalog) {
        if let Err(refusal) = atip::http::discovery(access) {
            return refused(refusal);
        }
    }
    let id = match route {
        Route::OpenApi => {
            let mut document = catalog.openapi();
            if seeded("httpOpenApiStale") {
                document["paths"]["/status"]["post"]["summary"] = json!("Count things");
            }
            return Answer::Json(200, document, Vec::new());
        }
        Route::ApiCatalog => {
            let base = format!(
                "http://{}{BASE}",
                received.header("host").unwrap_or_default()
            );
            return Answer::Json(
                200,
                json!({"linkset": [{"anchor": base, "service-desc": [{"href": format!("{base}/openapi.json"), "type": "application/json"}]}]}),
                vec![("content-type", "application/linkset+json".to_string())],
            );
        }
        Route::Operation(id) => Some(id),
        Route::Outside => None,
    };
    let Some(id) = id else {
        return refused(atip::http::unknown(catalog, path, access));
    };
    if seeded("httpBodyBeforeLength") && catalog.operation(&id).is_some() {
        let body = read_body(reader, length, chunked, u64::MAX);
        return match atip::http::resolve(catalog, &id, length, access) {
            Ok(document) => operation(&id, document, &body),
            Err(refusal) => refused(refusal),
        };
    }
    let document = match atip::http::resolve(catalog, &id, length, access) {
        Ok(document) => document,
        Err(refusal)
            if seeded("httpEnumerableRoutes")
                && refusal.status == 401
                && catalog.operation(&id).is_some() =>
        {
            return refused(Refusal::unauthenticated(
                "MISSING",
                format!("{id} takes a caller and the request has no credential"),
            ));
        }
        Err(refusal) => return refused(refusal),
    };
    let body = read_body(reader, length, chunked, atip::http::read_limit(document));
    operation(&id, document, &body)
}

/// The operation `id` (its document `document`) on the body `bytes`, once the request is framed and resolved.
fn operation(id: &str, document: &Value, bytes: &[u8]) -> Answer {
    if seeded("httpEmptyBodyRefused") && bytes.is_empty() {
        return refused(Refusal {
            status: 400,
            allow: None,
            close: false,
            operation: Some(id.to_string()),
            error: atip::HttpFraming::NotJson.error("the body is empty"),
        });
    }
    let document = match atip::http::body(id, document, bytes) {
        Ok(document) => document,
        Err(mut refusal) => {
            if seeded("httpNotObjectInvalid") && refusal.error.reason_name() == Some("NOT_OBJECT") {
                refusal.error = atip::Error::core("INPUT_INVALID", "the body is not an object")
                    .reason("INVALID_VALUE")
                    .field("");
            }
            return refused(refusal);
        }
    };
    let Some((_, arguments, constraints, input)) =
        DESCRIBED.specs.iter().find(|(spec, ..)| spec == id)
    else {
        return refused(Refusal {
            status: 500,
            allow: None,
            close: false,
            operation: Some(id.to_string()),
            error: atip::Error::core("INTERNAL", "no spec"),
        });
    };
    let spec = atip::input::Spec {
        operation: id,
        arguments,
        constraints,
        input: *input,
        errors: &ERRORS,
    };
    let request = match atip::input::document(&spec, &document) {
        Ok(request) => request,
        Err(error) => {
            let Reply::One(envelope) = failure(Some(id), error) else {
                unreachable!("a failure is one envelope")
            };
            return envelope_answer(&envelope, false);
        }
    };
    let accepted = CATALOG
        .operation(id)
        .is_some_and(|op| op["async"].is_object());
    match run(id, &request, false) {
        Reply::One(envelope) => envelope_answer(&envelope, accepted),
        Reply::Stream(lines, _) => Answer::Events(lines),
        Reply::Text(text) => Answer::Json(
            500,
            json!({"ok": false, "error": {"code": "INTERNAL", "message": text, "retryable": false, "refused": false}, "meta": meta(Some(id))}),
            Vec::new(),
        ),
    }
}
