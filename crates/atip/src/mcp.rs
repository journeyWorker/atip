//! The MCP binding's three tools (owner decision, 2026-12-01; the spec, `examples/2/mcp/` and `scripts/check-2.ts` follow
//! in their own change): one tool per effect, `read`, `write` and `destructive`, each taking `{operation, arguments}`
//! and serving only the operations of its effect. A step renders to `tools/call` of the tool its operation's effect
//! names ([`tool_name`], [`crate::Step::to_mcp`]); `tools/list` is the fixed list of the three ([`tools_list`]); an
//! operation called through another tool is refused ([`wrong_tool`]).

use serde_json::{json, Map, Value};

use crate::catalog::{error_fragment, meta_fragment};
use crate::doc::Effect;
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

/// The `inputSchema` every tool shares: `{operation, arguments?}`, `operation` an operation id, `arguments` its input
/// document (`{}` when omitted).
pub fn input_schema() -> Value {
    json!({
        "type": "object",
        "required": ["operation"],
        "properties": {
            "operation": {
                "type": "string",
                "maxLength": crate::id::MAX_OPERATION_ID,
                "pattern": "^[a-z][a-z0-9]*(-[a-z0-9]+)*(_[a-z][a-z0-9]*(-[a-z0-9]+)*)*$",
            },
            "arguments": {"type": "object"},
        },
        "additionalProperties": false,
    })
}

/// The `outputSchema` every tool shares: the envelope, `{ok, data?, error?, meta}`.
pub fn output_schema() -> Value {
    json!({
        "type": "object",
        "required": ["ok", "meta"],
        "properties": {"ok": {"type": "boolean"}, "data": {}, "error": error_fragment(), "meta": meta_fragment()},
    })
}

/// The annotations of the tool of `effect`: `read` is read-only; `write` and `destructive` are neither read-only nor
/// idempotent as tools (the operations they serve differ), and only `destructive` is destructive.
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

fn description(effect: Effect) -> &'static str {
    match effect {
        Effect::Read => "Run an operation that changes nothing. Call the operation schema to list the operations and their arguments.",
        Effect::Write => "Run an operation that creates or updates state. The operation schema lists the operations and their arguments.",
        Effect::Destructive => "Run an operation that deletes or overwrites data; without commit it previews the plan. The operation schema lists the operations and their arguments.",
    }
}

/// The `tools/list` entries: the three tools, each with its name, description, the shared `inputSchema` and
/// `outputSchema`, and its annotations. The same for every tool and catalog.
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

/// The refusal of `operation` called through the tool of `called` although its effect is `effect`: `INPUT_INVALID`,
/// reason `WRONG_TOOL`, `field` `/operation`, and a hint naming the operation with `arguments`, which a caller renders
/// through the right tool.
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Step;

    #[test]
    fn three_tools_named_by_effect() {
        let names: Vec<Value> = tools_list()
            .into_iter()
            .map(|tool| tool["name"].clone())
            .collect();
        assert_eq!(names, [json!("read"), json!("write"), json!("destructive")]);
        assert_eq!(tool_effect("write"), Some(Effect::Write));
        assert_eq!(tool_effect("member_show"), None);
        assert_eq!(
            annotations(Effect::Destructive)["destructiveHint"],
            json!(true)
        );
        assert_eq!(annotations(Effect::Write)["destructiveHint"], json!(false));
    }

    #[test]
    fn a_wrong_tool_is_refused_with_a_hint_through_the_right_one() {
        let arguments = Map::from_iter([("team".to_string(), json!("core"))]);
        let error = wrong_tool(
            "member_purge",
            arguments,
            Effect::Write,
            Effect::Destructive,
        );
        let value = serde_json::to_value(&error).expect("JSON");
        assert_eq!(
            (
                value["code"].clone(),
                value["reason"].clone(),
                value["field"].clone()
            ),
            (
                json!("INPUT_INVALID"),
                json!("WRONG_TOOL"),
                json!("/operation")
            )
        );
        let step = error
            .hint_value()
            .and_then(Hint::step)
            .expect("a runnable hint");
        assert_eq!(
            step.to_mcp(Effect::Destructive),
            json!({"name": "destructive", "arguments": {"operation": "member_purge", "arguments": {"team": "core"}}})
        );
        assert_eq!(
            Step::new("schema", Map::new()).to_mcp(Effect::Read)["name"],
            json!("read")
        );
    }
}
