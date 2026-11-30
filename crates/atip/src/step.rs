//! Steps (core 11.1) and their rendering on each binding (Table T9).
//!
//! A [`Step`] is a transport-free invocation `{operation, arguments, reason?}`: what `meta.next` lists and what an
//! `error.hint` names. It never holds a command line, a URL or another binding's syntax (core 11.3); a caller renders it
//! with the binding's rule, which needs no catalog:
//!
//! - CLI ([`Step::to_argv`], CLI binding 7.4): the words of the id, each control argument as its flag in a fixed order,
//!   the other arguments as `--input=<compact JSON>`, then `--json`;
//! - HTTP ([`Step::to_http`], HTTP binding 3.3): `POST {base}/<words joined by "/">` with the arguments as the body;
//! - MCP ([`Step::to_mcp`]): `tools/call` of the tool of the operation's effect ([`crate::mcp::tool_name`]), whose
//!   `arguments` are `{operation, arguments}`.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::id;

/// The six control arguments (core 4.3.2), in the order a CLI rendering gives their flags (CLI binding 7.4).
pub const CONTROL_ARGUMENTS: [&str; 6] =
    ["commit", "planDigest", "limit", "cursor", "all", "fields"];

/// Whether `name` is one of the six control arguments, which select a view or authorise a commit and are given on the
/// CLI only as flags.
pub fn is_control(name: &str) -> bool {
    CONTROL_ARGUMENTS.contains(&name)
}

/// A runnable step: an operation of the catalog and an input document that validates against its `Input` and
/// constraints, so that a caller can run it as it stands (core 11.1).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Step {
    pub operation: String,
    pub arguments: Map<String, Value>,
    /// One short description of why to run this step.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    /// The tool's own members (`x-<tool>`).
    #[serde(flatten)]
    pub extensions: BTreeMap<String, Value>,
}

/// An HTTP request a step renders to (HTTP binding 3.3): always `POST`, with `Content-Type: application/json`.
#[derive(Debug, Clone, PartialEq)]
pub struct HttpRequest {
    /// `POST`.
    pub method: &'static str,
    /// `{base}/<words joined by "/">`.
    pub path: String,
    /// The arguments, the JSON body.
    pub body: Value,
}

impl Step {
    /// A step that calls `operation` with `arguments`.
    pub fn new(operation: impl Into<String>, arguments: Map<String, Value>) -> Step {
        Step {
            operation: operation.into(),
            arguments,
            reason: None,
            extensions: BTreeMap::new(),
        }
    }

    /// The same step with the one-line reason to run it.
    pub fn reason(mut self, reason: impl Into<String>) -> Step {
        self.reason = Some(reason.into());
        self
    }

    /// The same step with the argument `name` set to `value`.
    pub fn with(mut self, name: impl Into<String>, value: impl Into<Value>) -> Step {
        self.arguments.insert(name.into(), value.into());
        self
    }

    /// The argv words after the tool name (CLI binding 7.4, Table T9): the words of the id; `commit: true` as
    /// `--commit`, `planDigest` as `--plan-digest=<v>`, `limit` as `--limit=<n>`, `cursor` as `--cursor=<v>`,
    /// `all: true` as `--all` and `fields` as `--fields=<a>,<b>`, in that order; the other arguments, when there are any,
    /// as `--input=<compact JSON>`; then `--json`. A control argument that is `false` gives no flag.
    pub fn to_argv(&self) -> Vec<String> {
        let mut argv: Vec<String> = id::words(&self.operation).map(str::to_string).collect();
        for name in CONTROL_ARGUMENTS {
            let Some(value) = self.arguments.get(name) else {
                continue;
            };
            let flag = id::flag_name(name);
            match value {
                Value::Bool(true) => argv.push(format!("--{flag}")),
                Value::Bool(false) => {}
                Value::Array(items) => {
                    let joined: Vec<String> = items.iter().map(word_of).collect();
                    argv.push(format!("--{flag}={}", joined.join(",")));
                }
                other => argv.push(format!("--{flag}={}", word_of(other))),
            }
        }
        let rest: Map<String, Value> = self
            .arguments
            .iter()
            .filter(|(name, _)| !is_control(name))
            .map(|(name, value)| (name.clone(), value.clone()))
            .collect();
        if !rest.is_empty() {
            argv.push(format!("--input={}", Value::Object(rest)));
        }
        argv.push("--json".to_string());
        argv
    }

    /// The HTTP request under the deployment prefix `base` (HTTP binding 3.3, Table T9): `POST {base}/<words>` with the
    /// arguments as the JSON body.
    pub fn to_http(&self, base: &str) -> HttpRequest {
        HttpRequest {
            method: "POST",
            path: id::route(base, &self.operation),
            body: Value::Object(self.arguments.clone()),
        }
    }

    /// The `params` of the MCP `tools/call` request: `{name, arguments: {operation, arguments}}`, `name` the tool of the
    /// target operation's `effect` ([`crate::mcp::tool_name`]), which the caller reads from the catalog.
    pub fn to_mcp(&self, effect: crate::doc::Effect) -> Value {
        let mut inner = Map::new();
        inner.insert(
            "operation".to_string(),
            Value::String(self.operation.clone()),
        );
        inner.insert(
            "arguments".to_string(),
            Value::Object(self.arguments.clone()),
        );
        let mut params = Map::new();
        params.insert(
            "name".to_string(),
            Value::String(crate::mcp::tool_name(effect).to_string()),
        );
        params.insert("arguments".to_string(), Value::Object(inner));
        Value::Object(params)
    }
}

/// A control argument's value as one argv word: a string as it is, any other value as its JSON text.
fn word_of(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        other => other.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn step(value: Value) -> Step {
        serde_json::from_value(value).expect("a step")
    }

    #[test]
    fn a_step_renders_to_argv_with_controls_as_flags_and_the_rest_as_input() {
        let commit = step(
            json!({"operation": "member_purge", "arguments": {"team": "core", "before": "2020-01-01",
            "commit": true, "planDigest": "sha256:9f2c"}}),
        );
        assert_eq!(
            commit.to_argv(),
            [
                "member",
                "purge",
                "--commit",
                "--plan-digest=sha256:9f2c",
                r#"--input={"before":"2020-01-01","team":"core"}"#,
                "--json"
            ]
        );
        let page = step(
            json!({"operation": "member_list", "arguments": {"team": "core", "limit": 2,
            "fields": ["profile.name", "owners[].email"], "cursor": "bWVt", "all": false}}),
        );
        assert_eq!(
            page.to_argv(),
            [
                "member",
                "list",
                "--limit=2",
                "--cursor=bWVt",
                "--fields=profile.name,owners[].email",
                r#"--input={"team":"core"}"#,
                "--json"
            ]
        );
        assert_eq!(
            step(json!({"operation": "schema", "arguments": {}})).to_argv(),
            ["schema", "--json"]
        );
    }

    #[test]
    fn a_step_renders_to_an_http_request_and_a_call_of_its_effect_s_tool() {
        let wait = step(
            json!({"operation": "deploy_status", "arguments": {"deployment": "d-7f3a", "wait": true}}),
        );
        let request = wait.to_http("/api");
        assert_eq!(
            (request.method, request.path.as_str()),
            ("POST", "/api/deploy/status")
        );
        assert_eq!(request.body, json!({"deployment": "d-7f3a", "wait": true}));
        assert_eq!(
            wait.to_mcp(crate::doc::Effect::Read),
            json!({"name": "read", "arguments": {"operation": "deploy_status",
                "arguments": {"deployment": "d-7f3a", "wait": true}}})
        );
    }
}
