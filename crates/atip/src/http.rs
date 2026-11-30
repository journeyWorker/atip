//! The HTTP binding's request processing and answer framing, free of any server (HTTP binding 2 to 6; Tables T1, T3,
//! T10).
//!
//! A server evaluates a request in the order of Table T10, the first failing step answering:
//!
//! 1. to 3. [`frame`]: the method (`GET` for the discovery routes, `POST` for an operation route), the media type of a
//!    non-empty body and the query string, from the head alone;
//! 4. the credential, the deployment's own concern (core 14.3): one presented and not valid is
//!    [`Refusal::unauthenticated`] with `INVALID` or `EXPIRED`, and a request that presents none has no caller;
//! 5. to 7. [`resolve`]: the route (`OPERATION_REQUIRED`, `OPERATION_NOT_FOUND`, or `401` for a request without a caller
//!    when the deployment requires one for any operation), the caller an operation requires ([`Access`]), and the body's
//!    declared length against the operation's `input.maxBytes`;
//! 8. [`body`]: at most that many bytes read, `NOT_JSON`, `NOT_OBJECT`; the operation then runs on what
//!    [`crate::input::document`] makes of it.
//!
//! Its envelope answers with [`crate::Envelope::http_status`] and `Content-Type: application/json` ([`JSON`]), or as
//! Server-Sent Events, one [`sse_event`] per stream line. A refusal of any step is a [`Refusal`]: its status, the
//! `Allow` of a 405, the operation the request resolved to, and the error; a `401` also carries the deployment's
//! `WWW-Authenticate` challenge.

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
    /// The length of the body: its `Content-Length`, or what a server read of a chunked body; 0 without one.
    pub length: u64,
}

/// What a framed request names.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Route {
    /// `GET {base}/openapi.json` (HTTP binding 5.2).
    OpenApi,
    /// `GET /.well-known/api-catalog` (RFC 9727, HTTP binding 5.2.2).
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
    /// The operation (or group) the request resolved to: `meta.operation` of the failure envelope.
    pub operation: Option<String>,
    pub error: Error,
}

impl Refusal {
    fn framing(framing: HttpFraming, message: impl Into<String>) -> Refusal {
        Refusal {
            status: framing.status(),
            allow: None,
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
            operation: None,
            error: Error::core("AUTHENTICATION_REQUIRED", message).reason(reason),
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
/// in the order of Table T10 steps 1 to 3: the discovery routes take `GET` and every other path `POST` (405, `Allow`); a
/// non-empty body is `application/json` (415); there is no query string (400). Each framing failure is `INPUT_INVALID`
/// with its reason and `field` `""`. A path outside `base` is [`Route::Outside`]: it names nothing, and the server
/// answers it with [`unknown`] after the credential, so that it tells a caller without one no more than an unknown
/// route does.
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
        if head.method != "GET" {
            return Err(Refusal {
                allow: Some("GET"),
                ..Refusal::framing(HttpFraming::MethodNotAllowed, "a discovery route takes GET")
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
    if head.length > 0 && !is_json(head.content_type) {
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

/// The answer to a request for a route that names no operation or group, `what` (Table T10 step 5): `401`
/// `AUTHENTICATION_REQUIRED` (`MISSING`) when the request has no caller and some operation is not open, so that a caller
/// without a credential cannot enumerate the routes; else `404` `OPERATION_NOT_FOUND`, whose `expected` lists the
/// operation ids: the request then has a caller, or every operation is open.
pub fn unknown(catalog: &Catalog, what: &str, access: Access<'_>) -> Refusal {
    let ids = catalog.operation_ids();
    let open_to_all = ids.iter().all(|id| (access.open)(id));
    if !access.caller && !open_to_all {
        return Refusal::unauthenticated("MISSING", "the request has no credential");
    }
    Refusal {
        status: 404,
        allow: None,
        operation: None,
        error: Error::core("OPERATION_NOT_FOUND", format!("no operation {what}")).expected(ids),
    }
}

/// The operation document `id` names in `catalog`, for a request with `access` and a body of `length` bytes (Table T10
/// steps 5 to 7, core 4.1.2): the base itself is `OPERATION_REQUIRED` with the top-level ids, a group
/// `OPERATION_REQUIRED` with its children (400, `meta.operation` the group), anything else outside the catalog
/// [`unknown`], all of them `AUTHENTICATION_REQUIRED` (`MISSING`, 401) instead when the request has no caller and some
/// operation is not open; an operation that is not open refuses a request without a caller the same way; a body longer
/// than the operation's `input.maxBytes` is `INPUT_TOO_LARGE` (413) before it is read.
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
            return Err(Refusal::unauthenticated(
                "MISSING",
                "the request has no credential",
            ));
        }
        let ids = |entries: &Value| -> Vec<String> {
            entries
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|entry| entry["operation"].as_str().map(str::to_string))
                .collect()
        };
        let (status, operation, error) = if id.is_empty() {
            let top: Vec<String> = ids(&catalog.tree["operations"])
                .into_iter()
                .filter(|id| !id.contains('_'))
                .collect();
            (
                400,
                None,
                Error::core("OPERATION_REQUIRED", "the route names no operation").expected(top),
            )
        } else if let Some(group) = catalog.groups.get(id) {
            (
                400,
                Some(id.to_string()),
                Error::core(
                    "OPERATION_REQUIRED",
                    format!("{id} is a group, not an operation"),
                )
                .expected(ids(&group["operations"])),
            )
        } else {
            return Err(unknown(catalog, id, access));
        };
        return Err(Refusal {
            status,
            allow: None,
            operation,
            error,
        });
    };
    if !access.caller && !(access.open)(id) {
        return Err(Refusal::unauthenticated(
            "MISSING",
            format!("{id} takes a caller and the request has no credential"),
        ));
    }
    let max = operation["input"]["maxBytes"].as_u64().unwrap_or(u64::MAX);
    if length > max {
        return Err(Refusal {
            operation: Some(id.to_string()),
            ..Refusal::framing(
                HttpFraming::TooManyBytes,
                format!("the body is {length} bytes, over input.maxBytes {max}"),
            )
        });
    }
    Ok(operation)
}

/// The input document of a body that is within `input.maxBytes` (HTTP binding 2.2.2, Table T10): an empty body is `{}`;
/// a body that is not UTF-8 JSON is `NOT_JSON`, one that is JSON and not an object `NOT_OBJECT` (400, `field` `""`).
///
/// # Errors
/// The [`Refusal`] of a body that is not a JSON object.
pub fn body(bytes: &[u8]) -> Result<Map<String, Value>, Refusal> {
    if bytes.is_empty() {
        return Ok(Map::new());
    }
    match serde_json::from_slice::<Value>(bytes) {
        Ok(Value::Object(document)) => Ok(document),
        Ok(_) => Err(Refusal::framing(
            HttpFraming::NotObject,
            "the body is JSON and not an object",
        )),
        Err(error) => Err(Refusal::framing(
            HttpFraming::NotJson,
            format!("the body is not UTF-8 JSON: {error}"),
        )),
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
            Some("GET")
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
        let group = resolve(&catalog, "member", 0, anyone).expect_err("a group");
        assert_eq!(
            (group.status, group.error.code(), group.operation.as_deref()),
            (400, "OPERATION_REQUIRED", Some("member"))
        );
        assert_eq!(group.error.expected_values(), ["member_list"]);
        let bare = resolve(&catalog, "", 0, anyone).expect_err("nothing named");
        assert_eq!(bare.error.expected_values(), ["member", "schema"]);
        let unknown = resolve(&catalog, "nosuch_xyz", 0, anyone).expect_err("unknown");
        assert_eq!(
            (unknown.status, unknown.error.code()),
            (404, "OPERATION_NOT_FOUND")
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
        assert_eq!(known.error.expected_values(), ["member_list", "schema"]);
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
        let missing = |refusal: Refusal| (refusal.status, refusal.error.reason_name());
        let closed = resolve(&catalog, "member_list", 100, nobody).expect_err("closed");
        assert_eq!(missing(closed), (401, Some("MISSING")));
        let unknown = resolve(&catalog, "nosuch_xyz", 0, nobody).expect_err("unknown");
        assert_eq!(missing(unknown), (401, Some("MISSING")));
        let group = resolve(&catalog, "member", 0, nobody).expect_err("a group");
        assert_eq!(missing(group), (401, Some("MISSING")));
        let caller = Access {
            caller: true,
            open: &schema_only,
        };
        let large = resolve(&catalog, "member_list", 11, caller).expect_err("too large");
        assert_eq!(large.status, 413);
    }

    #[test]
    fn a_body_is_an_object_or_refused_with_its_reason() {
        assert_eq!(body(b""), Ok(Map::new()));
        assert_eq!(body(br#"{"a":1}"#).map(|document| document.len()), Ok(1));
        let reason = |bytes: &[u8]| body(bytes).expect_err("a refusal").error.reason_name();
        assert_eq!(reason(b"[]"), Some("NOT_OBJECT"));
        assert_eq!(reason(b"{"), Some("NOT_JSON"));
        assert_eq!(reason(b"\xff"), Some("NOT_JSON"));
        assert_eq!(
            sse_event(&json!({"type": "event", "data": {"n": 1}})),
            "event: event\ndata: {\"data\":{\"n\":1},\"type\":\"event\"}\n\n"
        );
    }
}
