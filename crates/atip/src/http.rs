//! The HTTP binding's request processing and answer framing, free of any server (HTTP binding 2 to 6; Tables T1, T3,
//! T10).
//!
//! A server evaluates a request in the order of Table T10, the first failing step answering:
//!
//! 1. to 3. [`frame`]: the method (`GET` or `HEAD` for the discovery routes, `POST` for an operation route), the media
//!    type of a request that has a body and the query string, from the head alone; a discovery route is answered whatever
//!    its query string, body and media type;
//! 4. the credential, the deployment's own concern (core 14.3), on every route, the discovery routes included: one
//!    presented and not valid is [`Refusal::unauthenticated`] with `INVALID` or `EXPIRED`, and a request that presents
//!    none has no caller; a discovery route then answers by [`discovery`];
//! 5. to 7. [`resolve`]: the route (`OPERATION_REQUIRED`, `OPERATION_NOT_FOUND`, or `401` for a request without a caller
//!    when the deployment requires one for any operation), the caller an operation requires ([`Access`]), and the body's
//!    declared length against the operation's `input.maxBytes`;
//! 8. [`body`]: at most [`read_limit`] bytes read, `INPUT_TOO_LARGE` for a body that fills it, `NOT_JSON`, `NOT_OBJECT`;
//!    the operation then runs on what [`crate::input::document`] makes of it.
//!
//! Its envelope answers with [`crate::Envelope::http_status`] and `Content-Type: application/json` ([`JSON`]), or as
//! Server-Sent Events, one [`sse_event`] per stream line. A refusal of any step is a [`Refusal`]: its status, the
//! `Allow` of a 405, whether the server closes the connection, the operation the request resolved to, and the error; a
//! `401` also carries the deployment's `WWW-Authenticate` challenge.

use serde_json::{Map, Value};

use crate::catalog::Catalog;
use crate::error::Error;
use crate::outcome::HttpFraming;

/// The media type of every answer that is not a stream, and of a request body (HTTP binding 2.2.2, 3.1.1).
pub const JSON: &str = "application/json";
/// The media type of a stream (HTTP binding 6.1).
pub const EVENT_STREAM: &str = "text/event-stream";

/// What the head of a request says, as the server read it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Head<'a> {
    pub method: &'a str,
    /// The path of the request target, without its query string.
    pub path: &'a str,
    /// The query string after `?`; empty when there is none.
    pub query: &'a str,
    /// The `Content-Type` header, when the request has one.
    pub content_type: Option<&'a str>,
    /// The `Content-Length` header; 0 without one.
    pub length: u64,
    /// Whether the request has a `Transfer-Encoding` header, whatever its value: a body of no declared length.
    pub transfer_encoding: bool,
}

impl Head<'_> {
    /// Whether the request has a body (HTTP binding 3.1.1): a `Content-Length` over 0, or any `Transfer-Encoding`.
    pub fn has_body(&self) -> bool {
        self.length > 0 || self.transfer_encoding
    }
}

/// What a framed request names.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Route {
    /// `GET` or `HEAD` of `{base}/openapi.json` (HTTP binding 5.2).
    OpenApi,
    /// `GET` or `HEAD` of `/.well-known/api-catalog` (RFC 9727, HTTP binding 5.2.2).
    ApiCatalog,
    /// `POST {base}/<words>`: the id the words make, `""` for the base itself (not yet resolved against the catalog).
    Operation(String),
    /// A path outside `{base}`: no operation, answered by [`unknown`] once the credential is read, as an unknown route.
    Outside,
}

/// Who sent a request, once its credential was read (Table T10 step 4), and which operations answer without a caller:
/// a deployment's choice, which the catalog does not record (HTTP binding 2.2.4).
#[derive(Clone, Copy)]
pub struct Access<'a> {
    /// Whether the request presented a valid credential.
    pub caller: bool,
    /// Whether the operation `id` answers a request without a caller.
    pub open: &'a dyn Fn(&str) -> bool,
}

impl std::fmt::Debug for Access<'_> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Access")
            .field("caller", &self.caller)
            .finish_non_exhaustive()
    }
}

fn every_operation(_id: &str) -> bool {
    true
}

impl Access<'static> {
    /// A deployment that takes no credential: every operation answers every request.
    pub const ANYONE: Access<'static> = Access {
        caller: false,
        open: &every_operation,
    };
}

/// A request answered before its operation runs.
#[derive(Debug, Clone, PartialEq)]
pub struct Refusal {
    /// The HTTP status (Tables T1, T3, T10).
    pub status: u16,
    /// The `Allow` header of a 405.
    pub allow: Option<&'static str>,
    /// Whether the server closes the connection after the answer (`Connection: close`): the body of a request that is too
    /// large is not read to its end.
    pub close: bool,
    /// The operation (or group) the request resolved to: `meta.operation` of the failure envelope.
    pub operation: Option<String>,
    pub error: Error,
}

impl Refusal {
    fn framing(framing: HttpFraming, message: impl Into<String>) -> Refusal {
        Refusal {
            status: framing.status(),
            allow: None,
            close: framing == HttpFraming::TooManyBytes,
            operation: None,
            error: framing.error(message),
        }
    }

    /// `AUTHENTICATION_REQUIRED` with `reason` (`MISSING`, `INVALID`, `EXPIRED`): `401`, which the server sends with its
    /// `WWW-Authenticate` challenge (Table T10 steps 4 to 6).
    pub fn unauthenticated(reason: &'static str, message: impl Into<String>) -> Refusal {
        Refusal {
            status: 401,
            allow: None,
            close: false,
            operation: None,
            error: Error::core("AUTHENTICATION_REQUIRED", message).reason(reason),
        }
    }

    /// This refusal for the request that resolved to `operation`: its failure envelope names it.
    #[must_use]
    pub fn of(self, operation: &str) -> Refusal {
        Refusal {
            operation: Some(operation.to_string()),
            ..self
        }
    }
}

/// Whether a `Content-Type` is `application/json`, parameters such as `charset=utf-8` allowed (HTTP binding 2.2.2).
pub fn is_json(content_type: Option<&str>) -> bool {
    content_type
        .and_then(|value| value.split(';').next())
        .is_some_and(|media| media.trim().eq_ignore_ascii_case(JSON))
}

/// The path and the query string of a request target (`/item/list?x=1` → `("/item/list", "x=1")`).
pub fn split_target(target: &str) -> (&str, &str) {
    target.split_once('?').unwrap_or((target, ""))
}

/// What `head` names under `base` (a path prefix without a trailing `/`, possibly empty), refusing what a head alone shows
/// in the order of Table T10 steps 1 to 3: the discovery routes take `GET` and `HEAD` and every other path `POST` (405,
/// `Allow`); a request with a body ([`Head::has_body`]) is `application/json` (415); there is no query string (400). Each
/// framing failure is `INPUT_INVALID` with its reason and `field` `""`. A discovery route is answered whatever its query
/// string, body and media type. A path outside `base` is [`Route::Outside`]: it names nothing, and the server answers it
/// with [`unknown`] after the credential, so that it tells a caller without one no more than an unknown route does.
///
/// # Errors
/// The [`Refusal`] of the first step that fails.
pub fn frame(base: &str, head: &Head<'_>) -> Result<Route, Refusal> {
    let discovery = if head.path == format!("{base}/openapi.json") {
        Some(Route::OpenApi)
    } else if head.path == "/.well-known/api-catalog" {
        Some(Route::ApiCatalog)
    } else {
        None
    };
    if let Some(route) = discovery {
        if !matches!(head.method, "GET" | "HEAD") {
            return Err(Refusal {
                allow: Some("GET, HEAD"),
                ..Refusal::framing(
                    HttpFraming::MethodNotAllowed,
                    "a discovery route takes GET or HEAD",
                )
            });
        }
        return Ok(route);
    }
    let id = crate::id::of_route(base, head.path);
    if head.method != "POST" {
        return Err(Refusal {
            allow: Some("POST"),
            ..Refusal::framing(
                HttpFraming::MethodNotAllowed,
                format!("{} is not POST: every operation takes POST", head.method),
            )
        });
    }
    if head.has_body() && !is_json(head.content_type) {
        return Err(Refusal::framing(
            HttpFraming::UnsupportedMediaType,
            "the body is the input document, application/json",
        ));
    }
    if !head.query.is_empty() {
        return Err(Refusal::framing(
            HttpFraming::QueryString,
            "no argument travels in the URL: the arguments are the JSON body",
        ));
    }
    Ok(id.map_or(Route::Outside, Route::Operation))
}

/// Whether a discovery route answers a request with `access` once its credential was read (HTTP binding 5.2.2): a caller
/// is required for discovery exactly where the operation `schema` requires one, since both serve the catalog, and a
/// request without one then answers `401` `MISSING` (Table T10 step 6).
///
/// # Errors
/// The refusal of a request without a caller where `schema` is not open.
pub fn discovery(access: Access<'_>) -> Result<(), Refusal> {
    if access.caller || (access.open)("schema") {
        return Ok(());
    }
    Err(Refusal::unauthenticated(
        "MISSING",
        "the request has no credential and discovery takes a caller",
    ))
}

/// The `401` `MISSING` of a request without a caller for a route that is not open (Table T10 steps 5 and 6): one answer
/// for an unknown route, a group and a closed operation, so that it tells nothing of which of them the route is. It names
/// no operation and carries no `hint` or `field`.
fn no_credential() -> Refusal {
    Refusal::unauthenticated("MISSING", "the request has no credential")
}

/// The answer to a request for a route that names no operation or group, `what` (Table T10 step 5): `401`
/// `AUTHENTICATION_REQUIRED` (`MISSING`) when the request has no caller and some operation is not open, so that a caller
/// without a credential cannot enumerate the routes; else `404` `OPERATION_NOT_FOUND`, whose `expected` lists the ids
/// valid at the position `what` is at ([`Catalog::expected_at`]): the request then has a caller, or every operation is
/// open.
pub fn unknown(catalog: &Catalog, what: &str, access: Access<'_>) -> Refusal {
    let open_to_all = catalog.operation_ids().iter().all(|id| (access.open)(id));
    if !access.caller && !open_to_all {
        return no_credential();
    }
    Refusal {
        status: 404,
        allow: None,
        close: false,
        operation: None,
        error: Error::core("OPERATION_NOT_FOUND", format!("no operation {what}"))
            .expected(catalog.expected_at(what)),
    }
}

/// The operation document `id` names in `catalog`, for a request with `access` and a body of `length` declared bytes
/// (Table T10 steps 5 to 7, core 4.1.2): the base itself is `OPERATION_REQUIRED` with the root entries, a group
/// `OPERATION_REQUIRED` with its children (400, `meta.operation` the group), anything else outside the catalog
/// [`unknown`], all of them `AUTHENTICATION_REQUIRED` (`MISSING`, 401) instead when the request has no caller and some
/// operation is not open; an operation that is not open refuses a request without a caller the same way, step 5's answer
/// ([`no_credential`]), which names no operation; a body declared longer than the operation's `input.maxBytes` is `INPUT_TOO_LARGE`
/// (413, the connection closed) before it is read.
///
/// # Errors
/// The [`Refusal`] of the first step that fails.
pub fn resolve<'c>(
    catalog: &'c Catalog,
    id: &str,
    length: u64,
    access: Access<'_>,
) -> Result<&'c Value, Refusal> {
    let Some(operation) = catalog.operation(id) else {
        if !access.caller && catalog.operation_ids().iter().any(|id| !(access.open)(id)) {
            return Err(no_credential());
        }
        let (operation, error) = if id.is_empty() {
            (
                None,
                Error::core("OPERATION_REQUIRED", "the route names no operation")
                    .expected(catalog.children_of("")),
            )
        } else if catalog.groups.contains_key(id) {
            (
                Some(id.to_string()),
                Error::core(
                    "OPERATION_REQUIRED",
                    format!("{id} is a group, not an operation"),
                )
                .expected(catalog.children_of(id)),
            )
        } else {
            return Err(unknown(catalog, id, access));
        };
        return Err(Refusal {
            status: 400,
            allow: None,
            close: false,
            operation,
            error,
        });
    };
    if !access.caller && !(access.open)(id) {
        return Err(no_credential());
    }
    let max = max_bytes(operation);
    if length > max {
        return Err(too_large(id, max));
    }
    Ok(operation)
}

/// `input.maxBytes` of the operation document `operation`; no bound when it has none.
pub fn max_bytes(operation: &Value) -> u64 {
    operation["input"]["maxBytes"].as_u64().unwrap_or(u64::MAX)
}

/// The most bytes a server reads of the body of `operation`: `input.maxBytes` and one more, which shows that the bound is
/// passed without reading a body of no declared length to its end (HTTP binding 2.2.2).
pub fn read_limit(operation: &Value) -> u64 {
    max_bytes(operation).saturating_add(1)
}

/// The refusal of a body over the `max` bytes the operation `id` reads: `INPUT_TOO_LARGE` (413), `TOO_MANY_BYTES`, with
/// the connection closed, since the rest of the body is not read.
fn too_large(id: &str, max: u64) -> Refusal {
    Refusal::framing(
        HttpFraming::TooManyBytes,
        format!("the body is over input.maxBytes {max}"),
    )
    .of(id)
}

/// The input document of the body `bytes` of the operation `id` (document `operation`), read up to [`read_limit`] bytes
/// (HTTP binding 2.2.2, Table T10): an empty body is `{}`; a body that fills the limit is `INPUT_TOO_LARGE`; one that is
/// not UTF-8 JSON is `NOT_JSON`, one that is JSON and not an object `NOT_OBJECT` (400, `field` `""`). Every refusal names
/// the operation.
///
/// # Errors
/// The [`Refusal`] of a body that is too large or not a JSON object.
pub fn body(id: &str, operation: &Value, bytes: &[u8]) -> Result<Map<String, Value>, Refusal> {
    let max = max_bytes(operation);
    if u64::try_from(bytes.len()).is_ok_and(|length| length > max) {
        return Err(too_large(id, max));
    }
    if bytes.is_empty() {
        return Ok(Map::new());
    }
    match serde_json::from_slice::<Value>(bytes) {
        Ok(Value::Object(document)) => Ok(document),
        Ok(_) => Err(Refusal::framing(
            HttpFraming::NotObject,
            "the body is JSON and not an object",
        )
        .of(id)),
        Err(error) => Err(Refusal::framing(
            HttpFraming::NotJson,
            format!("the body is not UTF-8 JSON: {error}"),
        )
        .of(id)),
    }
}

/// One Server-Sent Event of a stream line (HTTP binding 6.1, Table T8): `event: <type>`, `data: <compact JSON>` and the
/// blank line that ends it.
pub fn sse_event(line: &Value) -> String {
    format!(
        "event: {}\ndata: {}\n\n",
        line["type"].as_str().unwrap_or_default(),
        crate::envelope::line(line)
    )
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn catalog() -> Catalog {
        let mut catalog = Catalog::new("acme", "1.0.0");
        catalog.insert(
            json!({"kind": "tree", "binding": "http", "level": "L1", "operations": [
            {"operation": "member", "kind": "group", "summary": "Members"},
            {"operation": "member_list", "summary": "List", "effect": "read"},
            {"operation": "schema", "summary": "Describe", "effect": "read"}]}),
        );
        catalog.insert(
            json!({"kind": "group", "operation": "member", "summary": "Members",
            "operations": [{"operation": "member_list", "summary": "List", "effect": "read"}]}),
        );
        catalog.insert(
            json!({"kind": "operation", "operation": "member_list", "summary": "List",
            "effect": "read", "input": {"maxBytes": 10}}),
        );
        catalog
    }

    fn head<'a>(
        method: &'a str,
        target: &'a str,
        content_type: Option<&'a str>,
        length: u64,
    ) -> Head<'a> {
        let (path, query) = split_target(target);
        Head {
            method,
            path,
            query,
            content_type,
            length,
            transfer_encoding: false,
        }
    }

    fn chunked<'a>(method: &'a str, target: &'a str, content_type: Option<&'a str>) -> Head<'a> {
        Head {
            transfer_encoding: true,
            ..head(method, target, content_type, 0)
        }
    }

    #[test]
    fn a_head_is_framed_in_the_order_of_table_t10() {
        let frame = |head: Head<'_>| frame("/api", &head);
        assert_eq!(
            frame(head("POST", "/api/member/list", Some(JSON), 2)),
            Ok(Route::Operation("member_list".into()))
        );
        assert_eq!(
            frame(head("GET", "/api/openapi.json", None, 0)),
            Ok(Route::OpenApi)
        );
        let refused = |head: Head<'_>| frame(head).expect_err("a refusal");
        let get = refused(head("GET", "/api/member/list?x=1", Some("text/plain"), 2));
        assert_eq!((get.status, get.allow), (405, Some("POST")));
        assert_eq!(get.error.reason_name(), Some("SYNTAX"));
        assert_eq!(
            refused(head("POST", "/api/openapi.json", None, 0)).allow,
            Some("GET, HEAD")
        );
        assert_eq!(
            frame(head("HEAD", "/api/openapi.json", None, 0)),
            Ok(Route::OpenApi)
        );
        assert_eq!(
            refused(head("HEAD", "/api/member/list", None, 0)).allow,
            Some("POST")
        );
        // A discovery route is answered whatever its query string, body and media type.
        assert_eq!(
            frame(head("GET", "/api/openapi.json?x=1", Some("text/plain"), 2)),
            Ok(Route::OpenApi)
        );
        assert_eq!(
            frame(chunked("GET", "/.well-known/api-catalog", None)),
            Ok(Route::ApiCatalog)
        );
        assert_eq!(
            refused(head("POST", "/api/member/list?x=1", Some("text/plain"), 2)).status,
            415
        );
        let query = refused(head("POST", "/api/member/list?x=1", Some(JSON), 2));
        assert_eq!((query.status, query.error.field_pointer()), (400, Some("")));
        assert_eq!(
            frame(head(
                "POST",
                "/api/member/list",
                Some("Application/JSON; charset=utf-8"),
                2
            )),
            Ok(Route::Operation("member_list".into()))
        );
        assert_eq!(
            frame(head("POST", "/api/member/list", None, 0)),
            Ok(Route::Operation("member_list".into()))
        );
        assert_eq!(frame(head("POST", "/other", None, 0)), Ok(Route::Outside));
        // A body is a `Content-Length` over 0 or any `Transfer-Encoding`: judged on the media type before it is read.
        assert_eq!(
            refused(chunked("POST", "/api/member/list", None)).status,
            415
        );
        assert_eq!(
            refused(chunked("POST", "/api/member/list", Some("text/plain"))).status,
            415
        );
        assert_eq!(
            frame(chunked("POST", "/api/member/list", Some(JSON))),
            Ok(Route::Operation("member_list".into()))
        );
        assert_eq!(
            frame(head("POST", "/api/member/list", Some("text/plain"), 0)),
            Ok(Route::Operation("member_list".into()))
        );
        assert_eq!(refused(head("GET", "/other", None, 0)).status, 405);
        assert_eq!(
            frame(head("GET", "/.well-known/api-catalog", None, 0)),
            Ok(Route::ApiCatalog)
        );
    }

    #[test]
    fn a_route_resolves_to_an_operation_within_its_bound() {
        let catalog = catalog();
        let anyone = Access::ANYONE;
        resolve(&catalog, "member_list", 10, anyone).expect("within its bound");
        let large = resolve(&catalog, "member_list", 11, anyone).expect_err("too large");
        assert_eq!((large.status, large.error.code()), (413, "INPUT_TOO_LARGE"));
        assert_eq!(large.operation.as_deref(), Some("member_list"));
        assert!(large.close, "the body is not read, the connection closes");
        let group = resolve(&catalog, "member", 0, anyone).expect_err("a group");
        assert_eq!(
            (group.status, group.error.code(), group.operation.as_deref()),
            (400, "OPERATION_REQUIRED", Some("member"))
        );
        assert_eq!(group.error.expected_values(), ["member_list"]);
        let bare = resolve(&catalog, "", 0, anyone).expect_err("nothing named");
        assert_eq!(bare.error.expected_values(), ["member", "schema"]);
        assert_eq!(bare.operation, None);
        let unknown = resolve(&catalog, "nosuch_xyz", 0, anyone).expect_err("unknown");
        assert_eq!(
            (unknown.status, unknown.error.code()),
            (404, "OPERATION_NOT_FOUND")
        );
        assert_eq!(
            unknown.error.expected_values(),
            ["member", "schema"],
            "no group is a prefix of the id: the root entries"
        );
        assert_eq!(unknown.operation, None);
        let inside = resolve(&catalog, "member_lst", 0, anyone).expect_err("unknown");
        assert_eq!(
            inside.error.expected_values(),
            ["member_list"],
            "the children of the deepest group that prefixes the id"
        );
    }

    #[test]
    fn a_discovery_route_takes_a_caller_where_schema_does() {
        assert_eq!(discovery(Access::ANYONE), Ok(()));
        let schema_only = |id: &str| id == "schema";
        let none = |_: &str| false;
        let open = Access {
            caller: false,
            open: &schema_only,
        };
        assert_eq!(discovery(open), Ok(()));
        let closed = Access {
            caller: false,
            open: &none,
        };
        let refused = discovery(closed).expect_err("a caller is required");
        assert_eq!(
            (refused.status, refused.error.reason_name()),
            (401, Some("MISSING"))
        );
        assert_eq!(
            discovery(Access {
                caller: true,
                ..closed
            }),
            Ok(())
        );
    }

    #[test]
    fn a_path_outside_the_base_tells_no_more_than_an_unknown_route() {
        let catalog = catalog();
        let schema_only = |id: &str| id == "schema";
        let nobody = Access {
            caller: false,
            open: &schema_only,
        };
        let anonymous = unknown(&catalog, "/other", nobody);
        assert_eq!(
            (anonymous.status, anonymous.error.reason_name()),
            (401, Some("MISSING"))
        );
        assert!(anonymous.error.expected_values().is_empty());
        let caller = Access {
            caller: true,
            open: &schema_only,
        };
        let known = unknown(&catalog, "/other", caller);
        assert_eq!(
            (known.status, known.error.code()),
            (404, "OPERATION_NOT_FOUND")
        );
        assert_eq!(known.error.expected_values(), ["member", "schema"]);
        let open = unknown(&catalog, "/other", Access::ANYONE);
        assert_eq!((open.status, open.error.expected_values().len()), (404, 2));
    }

    #[test]
    fn a_request_without_a_caller_learns_no_route_and_reaches_only_open_operations() {
        let catalog = catalog();
        let schema_only = |id: &str| id == "schema";
        let nobody = Access {
            caller: false,
            open: &schema_only,
        };
        let missing = |refusal: Refusal| {
            (
                refusal.status,
                refusal.error.reason_name(),
                refusal.operation,
            )
        };
        let closed = resolve(&catalog, "member_list", 100, nobody).expect_err("closed");
        assert_eq!(
            missing(closed.clone()),
            (401, Some("MISSING"), None),
            "a closed operation names no operation"
        );
        let unknown = resolve(&catalog, "nosuch_xyz", 0, nobody).expect_err("unknown");
        assert_eq!(closed, unknown, "steps 5 and 6 answer alike");
        let group = resolve(&catalog, "member", 0, nobody).expect_err("a group");
        assert_eq!(missing(group), (401, Some("MISSING"), None));
        let caller = Access {
            caller: true,
            open: &schema_only,
        };
        let large = resolve(&catalog, "member_list", 11, caller).expect_err("too large");
        assert_eq!(large.status, 413);
    }

    #[test]
    fn a_body_is_an_object_or_refused_with_its_reason() {
        let catalog = catalog();
        let operation = catalog.operation("member_list").expect("an operation");
        let read = |bytes: &[u8]| body("member_list", operation, bytes);
        assert_eq!(read(b""), Ok(Map::new()));
        assert_eq!(read(br#"{"a":1}"#).map(|document| document.len()), Ok(1));
        let refusal = |bytes: &[u8]| read(bytes).expect_err("a refusal");
        assert_eq!(refusal(b"[]").error.reason_name(), Some("NOT_OBJECT"));
        assert_eq!(refusal(b"{").error.reason_name(), Some("NOT_JSON"));
        assert_eq!(refusal(b"\xff").error.reason_name(), Some("NOT_JSON"));
        for bytes in [&b"[]"[..], b"{", b"\xff"] {
            assert_eq!(
                refusal(bytes).operation.as_deref(),
                Some("member_list"),
                "the operation resolved before the body was read"
            );
        }
        // `input.maxBytes` is 10: a body that fills the 11 bytes `read_limit` reads is too large, and closes.
        assert_eq!(read_limit(operation), 11);
        let large = refusal(b"{\"a\":\"xxxx\"}");
        assert_eq!(
            (large.status, large.error.reason_name(), large.close),
            (413, Some("TOO_MANY_BYTES"), true)
        );
        assert_eq!(large.error.field_pointer(), Some(""));
        assert_eq!(
            sse_event(&json!({"type": "event", "data": {"n": 1}})),
            "event: event\ndata: {\"data\":{\"n\":1},\"type\":\"event\"}\n\n"
        );
    }
}
