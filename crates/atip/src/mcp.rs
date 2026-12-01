//! The MCP binding's three tools (MCP binding 2.1, 5; decisions/D50): `read`, `write` and `destructive`, each taking
//! `{operation, arguments}` and serving the operations whose `effect` is its name.
//!
//! A step renders to a `tools/call` of the tool of its operation's effect ([`tool_name`], [`crate::Step::to_mcp`]).
//! `tools/list` is fixed whatever the catalog holds ([`tools_list`], Table T3b for the annotations), and the first line
//! of the server's `instructions` points at `read` with `{"operation":"schema"}` ([`instructions_line`]). A call is
//! resolved in the order of MCP binding 2.1.2 ([`resolve`]): an unknown tool name is a JSON-RPC error, a missing or
//! unknown operation and an operation of another effect ([`wrong_tool`]) are refusals in the tool result.
//!
//! The binding speaks MCP `2026-07-28` alone ([`REVISION`]): every request carries the protocol fields in `_meta`, and
//! one without them or of another revision gets the JSON-RPC error of [`protocol_error`] before anything else.

use serde_json::{json, Map, Value};

use crate::catalog::{error_fragment, meta_fragment, Catalog};
use crate::doc::{Effect, Level};
use crate::error::{Error, Hint};

/// The three MCP tools, by effect, in the order `tools/list` gives them.
pub const TOOLS: [Effect; 3] = [Effect::Read, Effect::Write, Effect::Destructive];

/// The MCP tool that serves the operations of `effect`: the effect's word (`read`, `write`, `destructive`).
pub const fn tool_name(effect: Effect) -> &'static str {
    effect.as_str()
}

/// The effect whose tool is named `name`.
pub fn tool_effect(name: &str) -> Option<Effect> {
    TOOLS.into_iter().find(|effect| tool_name(*effect) == name)
}

/// The `inputSchema` every tool shares (MCP binding 5.2.1): `{operation, arguments?}`, `operation` an operation id.
pub fn input_schema() -> Value {
    json!({
        "type": "object",
        "required": ["operation"],
        "additionalProperties": false,
        "properties": {
            "operation": {
                "type": "string",
                "pattern": "^[a-z][a-z0-9]*(-[a-z0-9]+)*(_[a-z][a-z0-9]*(-[a-z0-9]+)*)*$",
            },
            "arguments": {"type": "object"},
        },
    })
}

/// The `outputSchema` every tool shares (MCP binding 5.2.1): the generic envelope, with no `$defs`.
pub fn output_schema() -> Value {
    json!({
        "type": "object",
        "required": ["ok", "meta"],
        "properties": {"ok": {"type": "boolean"}, "data": {}, "error": error_fragment(), "meta": meta_fragment()},
    })
}

/// The annotations of the tool of `effect` (MCP binding 5.2.2, Table T3b): `read` is read-only; `write` and
/// `destructive` are not, only `destructive` is destructive, and neither is idempotent as a tool, since one tool
/// carries operations of every idempotency class.
pub fn annotations(effect: Effect) -> Value {
    match effect {
        Effect::Read => json!({"readOnlyHint": true}),
        Effect::Write | Effect::Destructive => json!({
            "readOnlyHint": false,
            "destructiveHint": effect == Effect::Destructive,
            "idempotentHint": false,
        }),
    }
}

/// The sentence every tool's description ends with.
const DISCOVER: &str = r#"Call read with {"operation":"schema"} to discover the operations."#;

fn description(effect: Effect) -> String {
    let runs = match effect {
        Effect::Read => "run an operation that only reads",
        Effect::Write => "run an operation that writes",
        Effect::Destructive => {
            "run an operation that deletes or rewrites data; without commit it only previews"
        }
    };
    format!("{}: {runs}. {DISCOVER}", tool_name(effect))
}

/// The `tools` of `tools/list` (MCP binding 5.2.1): the three tools in the order `read`, `write`, `destructive`, each
/// with its name, description, the shared `inputSchema` and `outputSchema`, and its annotations. The same for every
/// tool and catalog.
pub fn tools_list() -> Vec<Value> {
    TOOLS
        .into_iter()
        .map(|effect| {
            json!({
                "name": tool_name(effect),
                "description": description(effect),
                "inputSchema": input_schema(),
                "outputSchema": output_schema(),
                "annotations": annotations(effect),
            })
        })
        .collect()
}

/// The first line of the server's `instructions` (MCP binding 5.1.3): it points at `read` with
/// `{"operation":"schema"}`, and at L2 names `skills_show` too.
pub fn instructions_line(tool: &str, level: Level) -> String {
    let guide = if level == Level::L2 {
        r#"; read {"operation":"skills_show"} is the guide for agents"#
    } else {
        ""
    };
    format!(
        r#"{tool}: call the tool `read` with {{"operation":"schema"}} to discover the operations{guide}."#
    )
}

/// What keeps the server's `instructions` from pointing at discovery (MCP binding 5.1.3): its first line names the tool
/// `read` with `{"operation":"schema"}`, and at L2 (`guide`) names `skills_show` too. `None` when it does.
pub fn instructions_problem(instructions: &str, guide: bool) -> Option<String> {
    let first = instructions.split('\n').next().unwrap_or_default();
    let points = first.contains("`read`") && first.contains(r#"{"operation":"schema"}"#);
    if !points || (guide && !first.contains("skills_show")) {
        return Some(format!(
            r#"the first line of the server instructions points at `read` with {{"operation":"schema"}}{}: {first:?}"#,
            if guide { " and names skills_show" } else { "" }
        ));
    }
    None
}

/// The refusal of `operation` called through the tool of `called` although its effect is `effect` (MCP binding 2.1.3):
/// `INPUT_INVALID`, reason `WRONG_TOOL`, `field` `/operation` (a pointer into the tool's arguments), and a hint that is
/// the same step, the operation with the `arguments` given, whose text names the right tool. The answer's
/// `meta.operation` is the operation.
pub fn wrong_tool(
    operation: &str,
    arguments: Map<String, Value>,
    called: Effect,
    effect: Effect,
) -> Error {
    Error::core(
        "INPUT_INVALID",
        format!(
            "{operation} is a {} operation; call it through the tool {}, not {}",
            effect.as_str(),
            tool_name(effect),
            tool_name(called)
        ),
    )
    .reason("WRONG_TOOL")
    .field("/operation")
    .hint(Hint::operation(operation, arguments).with_text(format!(
        "call {operation} through the tool {}",
        tool_name(effect)
    )))
}

/// Why a `tools/call` is not run (MCP binding 2.1.2, 4.2).
#[derive(Debug, Clone, PartialEq)]
pub enum Refusal {
    /// `params.name` is none of the three tools: a JSON-RPC error `-32602` whose `data` is the failure envelope of this
    /// error (`OPERATION_NOT_FOUND`, `expected` the three names).
    UnknownTool(Error),
    /// A tool result with `isError: true` and the failure envelope of `error`; `meta.operation` is `operation`: set once
    /// the call named an operation of the catalog (a group for `OPERATION_REQUIRED`, the operation for `WRONG_TOOL` and
    /// for `arguments` that is no object), absent before.
    Refused {
        operation: Option<String>,
        error: Error,
    },
}

/// The JSON-RPC error code of an unknown tool name (MCP binding 2.1.2) and of a request without the protocol fields
/// (2.3.1): `-32602`, `Invalid params`.
pub const INVALID_PARAMS: i64 = -32602;

/// The MCP revision the binding speaks, and the only one (MCP binding 1.2).
pub const REVISION: &str = "2026-07-28";
/// The `_meta` key of a request's protocol version (MCP binding 2.3.1).
pub const VERSION_KEY: &str = "io.modelcontextprotocol/protocolVersion";
/// The `_meta` key of the client's capabilities, which MCP requires on every request (MCP binding 2.3.1).
pub const CAPABILITIES_KEY: &str = "io.modelcontextprotocol/clientCapabilities";
/// The JSON-RPC error code of a request of another revision (MCP binding 2.3.2): `UnsupportedProtocolVersion`.
pub const UNSUPPORTED_PROTOCOL_VERSION: i64 = -32022;
/// How long a client may keep the fixed `tools/list`, in milliseconds: one day (MCP binding 5.2.1).
pub const TOOLS_LIST_TTL_MS: u64 = 86_400_000;

/// The JSON-RPC `error` a request with `params` gets before anything the binding defines (MCP binding 2.3): `-32602`
/// when `_meta` lacks the protocol version or the client's capabilities (an `initialize` among them), its `data`
/// naming the supported revision; `-32022` with `{supported, requested}` for another revision. `None` for a request of
/// [`REVISION`].
pub fn protocol_error(params: &Value) -> Option<Value> {
    let meta = &params["_meta"];
    let Some(version) = meta[VERSION_KEY]
        .as_str()
        .filter(|_| meta[CAPABILITIES_KEY].is_object())
    else {
        return Some(json!({
            "code": INVALID_PARAMS,
            "message": format!("Invalid params: every request carries {VERSION_KEY} and {CAPABILITIES_KEY} in _meta"),
            "data": {"supported": [REVISION]},
        }));
    };
    (version != REVISION).then(|| {
        json!({
            "code": UNSUPPORTED_PROTOCOL_VERSION,
            "message": "Unsupported protocol version",
            "data": {"supported": [REVISION], "requested": version},
        })
    })
}

/// The result of `tools/list` (MCP binding 5.2.1): the fixed tools, one page, with the fixed caching hints.
pub fn tools_list_result() -> Value {
    json!({
        "resultType": "complete",
        "tools": tools_list(),
        "ttlMs": TOOLS_LIST_TTL_MS,
        "cacheScope": "public",
    })
}

/// A `tools/call` of `tool` with the tool arguments `{operation, arguments}`, resolved against `catalog` in the order of
/// MCP binding 2.1.2: the tool name, `operation` (present and a string), the operation in the catalog (a group is
/// `OPERATION_REQUIRED` with its children, anything else `OPERATION_NOT_FOUND` with the ids valid at that position,
/// [`Catalog::expected_at`]), the tool of its effect ([`wrong_tool`]), the size of `arguments` serialised as compact
/// JSON against the operation's `input.maxBytes` (`INPUT_TOO_LARGE`, `TOO_MANY_BYTES`, `field` `""`), then `arguments`:
/// omitted is the empty input document `{}` (MCP binding 2.2.1), an object is the input document, and any other value
/// is refused with `INPUT_INVALID`, reason `NOT_OBJECT`, `field` `/arguments` (Table T10). On success, the operation id
/// and its input document, which the operation then validates against its `Input`.
pub fn resolve(
    catalog: &Catalog,
    tool: &str,
    tool_arguments: &Map<String, Value>,
) -> Result<(String, Map<String, Value>), Refusal> {
    let Some(called) = tool_effect(tool) else {
        return Err(Refusal::UnknownTool(
            Error::core(
                "OPERATION_NOT_FOUND",
                format!("{tool} is not a tool of this server"),
            )
            .expected(TOOLS.map(tool_name)),
        ));
    };
    let operation = match tool_arguments.get("operation") {
        Some(Value::String(operation)) => operation,
        Some(other) => {
            return Err(Refusal::Refused {
                operation: None,
                error: Error::core("INPUT_INVALID", "operation is an operation id, a string")
                    .reason("INVALID_VALUE")
                    .field("/operation")
                    .received(other.clone()),
            })
        }
        None => {
            return Err(Refusal::Refused {
                operation: None,
                error: Error::core("INPUT_INVALID", "the tool's arguments name no operation")
                    .reason("MISSING_ARGUMENT")
                    .field("/operation"),
            })
        }
    };
    let given = tool_arguments.get("arguments");
    let Some(document) = catalog.operation(operation) else {
        let (code, group, expected): (&'static str, Option<String>, Vec<&str>) =
            if catalog.groups.contains_key(operation) {
                (
                    "OPERATION_REQUIRED",
                    Some(operation.clone()),
                    catalog.children_of(operation),
                )
            } else {
                ("OPERATION_NOT_FOUND", None, catalog.expected_at(operation))
            };
        return Err(Refusal::Refused {
            operation: group,
            error: Error::core(
                code,
                format!("{operation} is not an operation of this server"),
            )
            .expected(expected),
        });
    };
    let effect = match document["effect"].as_str() {
        Some("read") => Effect::Read,
        Some("write") => Effect::Write,
        _ => Effect::Destructive,
    };
    if effect != called {
        let arguments = given
            .and_then(Value::as_object)
            .cloned()
            .unwrap_or_default();
        return Err(Refusal::Refused {
            operation: Some(operation.clone()),
            error: wrong_tool(operation, arguments, called, effect),
        });
    }
    let bytes = given.map_or(2, |given| given.to_string().len());
    let max = document["input"]["maxBytes"].as_u64().unwrap_or(u64::MAX);
    if u64::try_from(bytes).unwrap_or(u64::MAX) > max {
        return Err(Refusal::Refused {
            operation: Some(operation.clone()),
            error: Error::core(
                "INPUT_TOO_LARGE",
                format!("the arguments are {bytes} bytes, over input.maxBytes {max}"),
            )
            .reason("TOO_MANY_BYTES")
            .field(""),
        });
    }
    let arguments = match given {
        None => Map::new(),
        Some(Value::Object(arguments)) => arguments.clone(),
        Some(other) => {
            return Err(Refusal::Refused {
                operation: Some(operation.clone()),
                error: Error::core(
                    "INPUT_INVALID",
                    "the tool's arguments member is the input document, a JSON object",
                )
                .reason("NOT_OBJECT")
                .field("/arguments")
                .received(other.clone()),
            })
        }
    };
    Ok((operation.clone(), arguments))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_request_without_the_protocol_fields_or_of_another_revision_is_a_protocol_error() {
        let meta = |version: &str| json!({"_meta": {VERSION_KEY: version, CAPABILITIES_KEY: {}}});
        assert_eq!(protocol_error(&meta(REVISION)), None);
        let other = protocol_error(&meta("2025-11-25")).expect("another revision");
        assert_eq!(other["code"], UNSUPPORTED_PROTOCOL_VERSION);
        assert_eq!(
            other["data"],
            json!({"supported": [REVISION], "requested": "2025-11-25"})
        );
        let initialize =
            protocol_error(&json!({"protocolVersion": "2025-11-25", "capabilities": {}}))
                .expect("no protocol fields");
        assert_eq!(
            (
                initialize["code"].clone(),
                initialize["data"]["supported"].clone()
            ),
            (json!(INVALID_PARAMS), json!([REVISION]))
        );
        assert!(protocol_error(&json!({"_meta": {VERSION_KEY: REVISION}})).is_some());
        assert_eq!(tools_list_result()["ttlMs"], 86_400_000);
    }
    use crate::Step;

    #[test]
    fn three_tools_named_by_effect() {
        let names: Vec<Value> = tools_list()
            .into_iter()
            .map(|tool| tool["name"].clone())
            .collect();
        assert_eq!(names, [json!("read"), json!("write"), json!("destructive")]);
        assert_eq!(
            tools_list()[0]["description"],
            json!(
                r#"read: run an operation that only reads. Call read with {"operation":"schema"} to discover the operations."#
            )
        );
        assert_eq!(tool_effect("write"), Some(Effect::Write));
        assert_eq!(tool_effect("member_show"), None);
        assert!(instructions_line("acme", Level::L2).contains(r#"{"operation":"schema"}"#));
        assert_eq!(
            instructions_problem(&instructions_line("acme", Level::L2), true),
            None
        );
        assert!(instructions_problem("acme: call the tool `schema`", false).is_some());
        assert!(instructions_problem(&instructions_line("acme", Level::L1), true).is_some());
    }

    /// A catalog with the group `member` and the destructive operation `member_purge`.
    fn purge_catalog() -> Catalog {
        let mut catalog = Catalog::new("acme", "1.0.0");
        catalog.insert(
            json!({"kind": "tree", "binding": "mcp", "level": "L1", "operations": [
            {"operation": "member", "kind": "group", "summary": "Members"},
            {"operation": "member_purge", "summary": "Purge", "effect": "destructive"}]}),
        );
        catalog.insert(
            json!({"kind": "group", "operation": "member", "summary": "Members", "operations": []}),
        );
        catalog.insert(
            json!({"kind": "operation", "operation": "member_purge", "summary": "Purge",
            "effect": "destructive"}),
        );
        catalog
    }

    #[test]
    fn a_wrong_tool_is_refused_with_a_hint_through_the_right_one() {
        let catalog = purge_catalog();
        let call = |tool: &str, arguments: Value| {
            resolve(&catalog, tool, arguments.as_object().expect("an object"))
        };
        let Err(Refusal::Refused { error, .. }) = call(
            "write",
            json!({"operation": "member_purge", "arguments": {"team": "core"}}),
        ) else {
            panic!("a wrong tool is refused");
        };
        let value = serde_json::to_value(&error).expect("JSON");
        assert_eq!(
            (value["reason"].clone(), value["field"].clone()),
            (json!("WRONG_TOOL"), json!("/operation"))
        );
        let step = error
            .hint_value()
            .and_then(Hint::step)
            .expect("a runnable hint");
        assert_eq!(
            step.to_mcp(Effect::Destructive),
            json!({"name": "destructive", "arguments": {"operation": "member_purge", "arguments": {"team": "core"}}})
        );
        assert!(matches!(
            call("member_purge", json!({})),
            Err(Refusal::UnknownTool(_))
        ));
        assert!(
            matches!(call("read", json!({})), Err(Refusal::Refused { error, .. }) if error.reason_name() == Some("MISSING_ARGUMENT"))
        );
        assert!(
            matches!(call("read", json!({"operation": "member"})), Err(Refusal::Refused { error, .. }) if error.code() == "OPERATION_REQUIRED")
        );
        assert!(
            matches!(call("read", json!({"operation": "nope"})), Err(Refusal::Refused { error, .. }) if error.code() == "OPERATION_NOT_FOUND")
        );
        assert_eq!(
            call("destructive", json!({"operation": "member_purge"})),
            Ok(("member_purge".to_string(), Map::new()))
        );
        assert_eq!(
            Step::new("schema", Map::new()).to_mcp(Effect::Read)["name"],
            json!("read")
        );
    }

    #[test]
    fn an_unknown_operation_lists_the_ids_valid_at_its_position() {
        let catalog = purge_catalog();
        let refused = |operation: &str| {
            let arguments = json!({ "operation": operation });
            match resolve(&catalog, "read", arguments.as_object().expect("an object")) {
                Err(Refusal::Refused { operation, error }) => (operation, error),
                other => panic!("{operation} is refused: {other:?}"),
            }
        };
        let (operation, error) = refused("nope");
        assert_eq!(operation, None);
        assert_eq!(error.expected_values(), ["member"], "the root entries");
        let (_, error) = refused("member_lst");
        assert_eq!(error.expected_values(), ["member_purge"]);
        let (operation, error) = refused("member");
        assert_eq!(operation.as_deref(), Some("member"));
        assert_eq!(error.expected_values(), ["member_purge"]);
    }

    #[test]
    fn arguments_that_are_not_an_object_are_refused_and_an_omitted_one_is_empty() {
        let catalog = purge_catalog();
        for (given, received) in [
            (json!([]), Some(json!([]))),
            (json!("bad"), Some(json!("bad"))),
            // `received` is any JSON value but `null` (core 6.1.1), so a `null` is refused without it
            (json!(null), None),
        ] {
            let tool_arguments = json!({"operation": "member_purge", "arguments": given});
            let refused = resolve(
                &catalog,
                "destructive",
                tool_arguments.as_object().expect("an object"),
            );
            let Err(Refusal::Refused { operation, error }) = refused else {
                panic!("arguments {given} is refused: {refused:?}");
            };
            assert_eq!(operation.as_deref(), Some("member_purge"), "{given}");
            assert_eq!(
                (error.code(), error.reason_name(), error.field_pointer()),
                ("INPUT_INVALID", Some("NOT_OBJECT"), Some("/arguments")),
                "{given}"
            );
            assert_eq!(error.received_value(), received.as_ref(), "{given}");
        }
        // the wrong tool is answered first, whatever `arguments` holds (MCP binding 2.1.2 step 4)
        let wrong = json!({"operation": "member_purge", "arguments": []});
        let refused = resolve(&catalog, "write", wrong.as_object().expect("an object"));
        assert!(
            matches!(refused, Err(Refusal::Refused { error, .. }) if error.reason_name() == Some("WRONG_TOOL"))
        );
        let omitted = json!({"operation": "member_purge"});
        assert_eq!(
            resolve(
                &catalog,
                "destructive",
                omitted.as_object().expect("an object")
            ),
            Ok(("member_purge".to_string(), Map::new()))
        );
    }
}
