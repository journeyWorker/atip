//! The fake tool's MCP binding: `fake serve` with `FAKE_MCP` in its environment serves the same operations, on the same
//! state (the working directory), as an MCP server over stdio, with the `atip` crate's MCP adapter (`atip::mcp`): the
//! three umbrella tools by effect, the order of MCP binding 2.1.2, the envelope in `structuredContent` and as text,
//! `isError`, and one progress notification per stream event when the caller gives a token. It speaks both MCP eras: a
//! request with the protocol version in `_meta` (`2026-07-28`, `server/discover`) and the `initialize` handshake
//! (`2025-11-25`), which holds for the rest of the process. Each seed named `mcp…` breaks one rule of the binding; the
//! seeds named `parity…` make the MCP binding answer otherwise than the CLI.

use std::io::{BufRead, Write};
use std::sync::LazyLock;

use serde_json::{json, Map, Value};

use atip::doc::Level;
use atip::mcp::Refusal;
use atip::{Binding, Catalog, Error};

use crate::{failure, outgoing, run, seeded, Reply, DESCRIBED, ERRORS, TOOL, VERSION};

/// The revision of the stateless era.
const MODERN: &str = "2026-07-28";
/// The revision of the `initialize` era.
const LEGACY: &str = "2025-11-25";

/// The catalog the MCP binding serves over stdio, where the operations with a `path` argument stay (core 12.2.2).
pub static CATALOG: LazyLock<Catalog> =
    LazyLock::new(|| DESCRIBED.catalog.project(Binding::Mcp, true));

/// The server: reads one JSON-RPC message per line of stdin until it ends, and answers each in turn on stdout.
pub fn serve() {
    let stdin = std::io::stdin();
    let mut server = Server { legacy: false };
    for line in stdin.lock().lines() {
        let Ok(line) = line else {
            break;
        };
        if line.trim().is_empty() {
            continue;
        }
        server.handle(&line);
    }
}

/// Writes one message as one line of stdout.
fn send(message: &Value) {
    let mut stdout = std::io::stdout().lock();
    let _written = writeln!(stdout, "{}", atip::line(message)).and_then(|()| stdout.flush());
}

fn error(id: &Value, code: i64, message: &str, data: Option<Value>) -> Value {
    let mut error = json!({"code": code, "message": message});
    if let Some(data) = data {
        error["data"] = data;
    }
    json!({"jsonrpc": "2.0", "id": id, "error": error})
}

/// The process's era: `initialize` makes it the legacy one.
struct Server {
    legacy: bool,
}

impl Server {
    fn handle(&mut self, line: &str) {
        let Ok(message) = serde_json::from_str::<Value>(line) else {
            send(&error(&Value::Null, -32700, "Parse error", None));
            return;
        };
        let (Some(method), Some(id)) = (message["method"].as_str(), message.get("id")) else {
            // a notification, or the answer to a request of the server
            return;
        };
        let params = message["params"].as_object().cloned().unwrap_or_default();
        if method == "initialize" {
            self.legacy = true;
            send(&json!({"jsonrpc": "2.0", "id": id, "result": {
                "protocolVersion": LEGACY,
                "capabilities": {"tools": {}},
                "serverInfo": {"name": TOOL, "version": VERSION},
                "instructions": instructions(),
            }}));
            return;
        }
        if !self.legacy {
            let asked = params
                .get("_meta")
                .and_then(|meta| meta.get("io.modelcontextprotocol/protocolVersion"))
                .and_then(Value::as_str);
            if asked != Some(MODERN) {
                send(&error(
                    id,
                    -32022,
                    "Unsupported protocol version",
                    Some(json!({"supported": [MODERN, LEGACY], "requested": asked})),
                ));
                return;
            }
        }
        let result = match method {
            "server/discover" => json!({
                "supportedVersions": [MODERN, LEGACY],
                "capabilities": {"tools": {}},
                "_meta": {"io.modelcontextprotocol/serverInfo": {"name": TOOL, "version": VERSION}},
                "instructions": instructions(),
                "ttlMs": 0,
                "cacheScope": "private",
            }),
            "ping" if self.legacy => json!({}),
            "tools/list" => {
                let mut tools = atip::mcp::tools_list();
                if seeded("mcpToolsListOrder") {
                    tools.swap(1, 2);
                }
                let mut result = json!({"tools": tools});
                if !self.legacy {
                    result["ttlMs"] = json!(0);
                    result["cacheScope"] = json!("private");
                }
                result
            }
            "tools/call" => match self.call(id, &params) {
                Ok(result) => result,
                Err(response) => {
                    send(&response);
                    return;
                }
            },
            _ => {
                send(&error(
                    id,
                    -32601,
                    &format!("Method not found: {method}"),
                    None,
                ));
                return;
            }
        };
        let mut result = result;
        if !self.legacy {
            result["resultType"] = json!("complete");
        }
        send(&json!({"jsonrpc": "2.0", "id": id, "result": result}));
    }

    /// A `tools/call`, resolved in the order of MCP binding 2.1.2: its result, or the JSON-RPC error of an unknown tool.
    fn call(&self, id: &Value, params: &Map<String, Value>) -> Result<Value, Value> {
        let name = params
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or_default();
        let tool_arguments = params
            .get("arguments")
            .and_then(Value::as_object)
            .cloned()
            .unwrap_or_default();
        let token = params
            .get("_meta")
            .and_then(|meta| meta.get("progressToken"))
            .cloned();
        let (operation, arguments) = match atip::mcp::resolve(&CATALOG, name, &tool_arguments) {
            Ok(resolved) => resolved,
            Err(Refusal::UnknownTool(refusal)) => {
                let envelope = envelope_of(failure(None, refusal));
                if seeded("mcpUnknownToolResult") {
                    return Ok(self.result(envelope));
                }
                return Err(error(
                    id,
                    atip::mcp::INVALID_PARAMS,
                    &format!("Unknown tool: {name}"),
                    Some(envelope),
                ));
            }
            Err(Refusal::Refused { operation, error }) => {
                let runs = seeded("mcpWrongToolRuns") && error.reason_name() == Some("WRONG_TOOL");
                match (runs, operation) {
                    (true, Some(operation)) => {
                        let given = tool_arguments
                            .get("arguments")
                            .and_then(Value::as_object)
                            .cloned()
                            .unwrap_or_default();
                        (operation, given)
                    }
                    (_, operation) => {
                        return Ok(self.result(envelope_of(failure(operation.as_deref(), error))))
                    }
                }
            }
        };
        if seeded("mcpElicits") && operation == "item_show" {
            send(
                &json!({"jsonrpc": "2.0", "id": "elicit-1", "method": "elicitation/create", "params": {
                    "message": "Which item?",
                    "requestedSchema": {"type": "object", "properties": {"name": {"type": "string"}}},
                }}),
            );
        }
        let reply = operate(&operation, &arguments);
        match reply {
            Reply::One(envelope) => {
                let mut value = outgoing(&envelope);
                self.change(&operation, &mut value);
                Ok(self.result(value))
            }
            Reply::Stream(lines, _) => {
                let mut count = 0;
                for line in lines.iter().filter(|line| line["type"] == "event") {
                    count += 1;
                    let token = match (&token, seeded("mcpProgressWithoutToken")) {
                        (Some(token), _) => token.clone(),
                        (None, true) => json!("unasked"),
                        (None, false) => continue,
                    };
                    send(
                        &json!({"jsonrpc": "2.0", "method": "notifications/progress", "params": {
                            "progressToken": token,
                            "progress": count,
                            "message": atip::line(&line["data"]),
                        }}),
                    );
                }
                match lines.last().filter(|line| line["type"] == "end") {
                    Some(end) => Ok(self.result(end["result"].clone())),
                    None => Err(error(
                        id,
                        -32603,
                        "Internal error: the stream has no end",
                        None,
                    )),
                }
            }
            Reply::Text(text) => Err(error(id, -32603, &format!("Internal error: {text}"), None)),
        }
    }

    /// The seeds that make the MCP binding answer otherwise than the CLI, or one era otherwise than the other.
    fn change(&self, operation: &str, value: &mut Value) {
        if value["ok"] != true {
            return;
        }
        if seeded("mcpLegacyDiffers") && self.legacy && operation == "status" {
            value["data"]["items"] = json!(value["data"]["items"].as_u64().unwrap_or(0) + 100);
        }
        if seeded("parityAnswerDiffers") && operation == "item_show" {
            value["data"]["size"] = json!(value["data"]["size"].as_u64().unwrap_or(0) + 1);
        }
    }

    /// The tool result of `envelope` (MCP binding 3.1): the envelope in `structuredContent` and as compact text, and
    /// `isError` when it is a failure.
    fn result(&self, envelope: Value) -> Value {
        let mut text = atip::line(&envelope);
        if seeded("mcpTextDiffers") && envelope["meta"]["operation"] == "status" {
            let mut other = envelope.clone();
            other["meta"]
                .as_object_mut()
                .map(|meta| meta.remove("operation"));
            text = atip::line(&other);
        }
        let mut is_error = envelope["ok"] != true;
        if seeded("mcpIsErrorFalse") && envelope["error"]["reason"] == "UNKNOWN_ARGUMENT" {
            is_error = false;
        }
        json!({
            "content": [{"type": "text", "text": text}],
            "structuredContent": envelope,
            "isError": is_error,
        })
    }
}

/// The server's instructions: their first line points at `read` with `{"operation":"schema"}` (MCP binding 5.1.3).
fn instructions() -> String {
    if seeded("mcpInstructionsOld") {
        return format!("{TOOL}: call the tool `schema` to discover the operations.");
    }
    format!(
        "{}\nEvery answer is one envelope in structuredContent.",
        atip::mcp::instructions_line(TOOL, Level::L2)
    )
}

fn envelope_of(reply: Reply) -> Value {
    match reply {
        Reply::One(envelope) => outgoing(&envelope),
        _ => unreachable!("a failure is one envelope"),
    }
}

/// The operation `operation` on the input document `arguments`, once the call resolved: its size, its `Input`, then the
/// operation itself.
fn operate(operation: &str, arguments: &Map<String, Value>) -> Reply {
    let Some((_, specs, constraints, input)) =
        DESCRIBED.specs.iter().find(|(spec, ..)| spec == operation)
    else {
        return failure(Some(operation), Error::core("INTERNAL", "no spec"));
    };
    let max = CATALOG
        .operation(operation)
        .and_then(|document| document["input"]["maxBytes"].as_u64())
        .unwrap_or(u64::MAX);
    let bytes =
        u64::try_from(Value::Object(arguments.clone()).to_string().len()).unwrap_or(u64::MAX);
    if bytes > max {
        return failure(
            Some(operation),
            atip::HttpFraming::TooManyBytes.error(format!(
                "the input document is {bytes} bytes, over input.maxBytes {max}"
            )),
        );
    }
    let spec = atip::input::Spec {
        operation,
        arguments: specs,
        constraints,
        input: *input,
        errors: &ERRORS,
    };
    match atip::input::document(&spec, arguments) {
        Ok(request) => run(operation, &request, false),
        Err(error) => failure(Some(operation), error),
    }
}
