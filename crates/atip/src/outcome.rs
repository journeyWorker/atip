//! Each binding's outcome signal (Table T3 of each binding): the CLI exit status, the HTTP status, MCP's `isError`.
//!
//! Every answer has one [`Outcome`] (success, a failure after the operation ran, or a refusal), read from `ok` and
//! `error.refused`; the CLI maps it to an exit status ([`Outcome::exit`]) and MCP to `isError`
//! ([`Outcome::is_error`]). HTTP maps a failure by its code's condition instead ([`http_status`]), so that the status
//! is the code's everywhere, and adds the framing failures of Table T10 ([`HttpFraming`]).

use crate::condition::condition_of;
use crate::condition::Condition;

/// The CLI exit status of a success (CLI binding 6.1).
pub const EXIT_SUCCESS: u8 = 0;
/// The CLI exit status of a failure after the operation ran (`error.refused: false`).
pub const EXIT_FAILED: u8 = 1;
/// The CLI exit status of a refusal (`error.refused: true`).
pub const EXIT_REFUSED: u8 = 2;

/// What happened, on every binding (core 1.3): `ok` and, on failure, `error.refused`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    /// `ok: true`.
    Success,
    /// `ok: false`, `error.refused: false`: the operation ran, and its answer is negative, incomplete or timed out.
    Failed,
    /// `ok: false`, `error.refused: true`: the operation did not start, and nothing changed.
    Refused,
}

impl Outcome {
    /// The outcome of an answer: `refused` is read only on a failure.
    pub const fn of(ok: bool, refused: bool) -> Outcome {
        match (ok, refused) {
            (true, _) => Outcome::Success,
            (false, false) => Outcome::Failed,
            (false, true) => Outcome::Refused,
        }
    }

    /// The CLI exit status (CLI binding 6.1, Table T3): 0, 1 or 2.
    pub const fn exit(self) -> u8 {
        match self {
            Outcome::Success => EXIT_SUCCESS,
            Outcome::Failed => EXIT_FAILED,
            Outcome::Refused => EXIT_REFUSED,
        }
    }

    /// The MCP `isError` of a `tools/call` result (MCP binding 4.1): true for every failure.
    pub const fn is_error(self) -> bool {
        !matches!(self, Outcome::Success)
    }
}

/// The HTTP status of a success (HTTP binding 4.1): `202` when an operation with `async` accepted work, else `200`.
pub const fn http_success(accepted: bool) -> u16 {
    if accepted {
        202
    } else {
        200
    }
}

/// The HTTP status of a condition (HTTP binding 4.1, Table T3).
pub const fn condition_status(condition: Condition) -> u16 {
    match condition {
        Condition::Invalid | Condition::Required => 400,
        Condition::Denied => 403,
        Condition::NotFound => 404,
        Condition::Exists | Condition::Conflict | Condition::Stale | Condition::Expired => 409,
        Condition::TooLarge => 413,
        Condition::Corrupt | Condition::Failed | Condition::Incomplete => 500,
        Condition::Unsupported => 501,
        Condition::Unavailable => 503,
        Condition::Timeout => 504,
    }
}

/// The HTTP status of a failure with `code` (HTTP binding 4.1, Table T3): `401` for `AUTHENTICATION_REQUIRED`, else
/// the status of its condition; `500` for `INTERNAL`, `UNVERIFIABLE` and a code no condition reads (a defect of the
/// tool). A `reason` never changes it.
pub fn http_status(code: &str) -> u16 {
    if code == "AUTHENTICATION_REQUIRED" {
        return 401;
    }
    condition_of(code).map_or(500, condition_status)
}

/// The fixed description of an HTTP status in a derived OpenAPI document (HTTP binding 5.2.1), for every status
/// Table T3 maps to and `415`; `None` for another.
pub const fn status_description(status: u16) -> Option<&'static str> {
    Some(match status {
        200 => "Success",
        202 => "Accepted: the work was started and is not done",
        400 => "Refused: the request is invalid or lacks something it needs",
        401 => "Refused: authentication is required",
        403 => "Refused: the caller is not permitted",
        404 => "Refused: a named object does not exist",
        409 => "Refused: the request conflicts with the target's state or an earlier answer",
        413 => "Refused: the request is too large",
        415 => "Refused: the media type is not application/json",
        500 => "The operation failed, or the tool did",
        501 => "Refused: not supported here",
        503 => "Refused: unavailable now; repeat later",
        504 => "The wait ran out of time",
        _ => return None,
    })
}

/// A failure of the HTTP request frame (HTTP binding 4.3, Table T10), answered before any operation runs.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HttpFraming {
    /// A method other than `POST` on an operation route: `405`, with `Allow: POST`.
    MethodNotAllowed,
    /// A non-empty body without `Content-Type: application/json`: `415`.
    UnsupportedMediaType,
    /// A query string on an operation route: `400`.
    QueryString,
    /// A body over the operation's `input.maxBytes`: `413`.
    TooManyBytes,
    /// A body that is not UTF-8 JSON: `400`.
    NotJson,
    /// A JSON body that is not an object: `400`.
    NotObject,
}

impl HttpFraming {
    /// The HTTP status.
    pub const fn status(self) -> u16 {
        match self {
            HttpFraming::MethodNotAllowed => 405,
            HttpFraming::UnsupportedMediaType => 415,
            HttpFraming::QueryString | HttpFraming::NotJson | HttpFraming::NotObject => 400,
            HttpFraming::TooManyBytes => 413,
        }
    }

    /// The error code of the failure envelope.
    pub const fn code(self) -> &'static str {
        match self {
            HttpFraming::TooManyBytes => "INPUT_TOO_LARGE",
            _ => "INPUT_INVALID",
        }
    }

    /// The reason of the failure envelope (core 6.4.3).
    pub const fn reason(self) -> &'static str {
        match self {
            HttpFraming::MethodNotAllowed
            | HttpFraming::UnsupportedMediaType
            | HttpFraming::QueryString => "SYNTAX",
            HttpFraming::TooManyBytes => "TOO_MANY_BYTES",
            HttpFraming::NotJson => "NOT_JSON",
            HttpFraming::NotObject => "NOT_OBJECT",
        }
    }

    /// The failure as an error, `field` `""` (the request as a whole).
    pub fn error(self, message: impl Into<String>) -> crate::Error {
        crate::Error::core(self.code(), message)
            .reason(self.reason())
            .field("")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_outcome_maps_to_the_exit_and_is_error() {
        assert_eq!(Outcome::of(true, true).exit(), 0);
        assert_eq!(Outcome::of(false, false).exit(), 1);
        assert_eq!(Outcome::of(false, true).exit(), 2);
        assert!(!Outcome::Success.is_error());
        assert!(Outcome::Failed.is_error() && Outcome::Refused.is_error());
    }

    #[test]
    fn a_failure_s_http_status_is_its_code_s() {
        let cases = [
            ("INPUT_INVALID", 400),
            ("OPERATION_REQUIRED", 400),
            ("AUTHENTICATION_REQUIRED", 401),
            ("DEPLOY_DENIED", 403),
            ("OPERATION_NOT_FOUND", 404),
            ("PLAN_STALE", 409),
            ("IDEMPOTENCY_KEY_CONFLICT", 409),
            ("INPUT_TOO_LARGE", 413),
            ("STORE_CORRUPT", 500),
            ("BATCH_INCOMPLETE", 500),
            ("INTERNAL", 500),
            ("UNVERIFIABLE", 500),
            ("FEATURE_UNSUPPORTED", 501),
            ("STORE_UNAVAILABLE", 503),
            ("DEPLOYMENT_TIMEOUT", 504),
            ("NO_CONDITION", 500),
        ];
        for (code, status) in cases {
            assert_eq!(http_status(code), status, "{code}");
            assert!(status_description(status).is_some());
        }
        assert_eq!(http_success(true), 202);
        assert_eq!(http_success(false), 200);
    }

    #[test]
    fn a_framing_failure_has_its_status_code_and_reason() {
        let error = HttpFraming::MethodNotAllowed.error("only POST");
        assert_eq!(HttpFraming::MethodNotAllowed.status(), 405);
        assert_eq!(error.code(), "INPUT_INVALID");
        assert_eq!(error.reason_name(), Some("SYNTAX"));
        assert_eq!(error.field_pointer(), Some(""));
        assert_eq!(
            HttpFraming::TooManyBytes.error("big").code(),
            "INPUT_TOO_LARGE"
        );
    }
}
