//! The MCP driver (MCP binding 2 to 7; approaches/checker.md 3.5): the tool runs as an MCP server over stdio, started by
//! the fixture's `serve.mcp` entry once per sequence in its copy of the fixture state and stopped with its process group
//! when the sequence is over. The driver is a client of both MCP eras: it probes with `server/discover` and speaks
//! `2026-07-28` (every request carries its protocol version in `_meta`) to a server that answers it, and falls back to
//! the `initialize` handshake of `2025-11-25` otherwise (MCP `2026-07-28`, stdio: backward compatibility). The era found
//! first holds for the run.
//!
//! A request becomes a `tools/call` of the umbrella tool of its operation's effect with `{operation, arguments}` (Table
//! T9); the answer is the envelope in `structuredContent` (or in the `data` of a JSON-RPC error), with the JSON-RPC
//! response, the notifications and any request the server sent while the call was open. A server-to-client request is
//! answered with a JSON-RPC error at once, so that a server waiting for it cannot hold the call. The checks of the MCP
//! binding alone send what the rendering never makes (another tool, a missing operation, `arguments` that is no object,
//! a `progressToken`, `tools/list`) through [`McpDriver::send_raw`] and [`McpDriver::rpc`].

use std::collections::{BTreeMap, BTreeSet};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::Path;
use std::process::{Child, ChildStdin, Stdio};
use std::rc::Rc;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock, PoisonError};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use serde_json::{json, Map, Value};

use super::{Answer, Driver, Request, State, Transport};
use crate::exec::{Call, RunError, Runner, Setting};
use crate::fixture::{Fixture, McpServe};
use crate::platform;
use crate::snapshot::changed;

/// The revision of the stateless era the driver speaks.
pub const MODERN: &str = "2026-07-28";
/// The revision of the `initialize` era the driver speaks.
pub const LEGACY: &str = "2025-11-25";
/// The JSON-RPC error of a modern server that does not speak the version a request asked for.
const UNSUPPORTED_PROTOCOL_VERSION: i64 = -32022;
/// How long the `server/discover` probe waits for an answer before the server counts as one of the `initialize` era.
const PROBE_LIMIT: Duration = Duration::from_secs(3);

/// The era of the MCP protocol a server is spoken to in.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Era {
    /// `2026-07-28`: no handshake, the version in every request's `_meta`.
    Modern,
    /// `2025-11-25`: the `initialize` handshake, then the requests.
    Legacy,
}

/// What the server said of itself when the driver met it.
#[derive(Debug, Clone, PartialEq)]
pub struct Handshake {
    pub era: Era,
    /// The revisions the server speaks: `supportedVersions` of `server/discover`, else the one `initialize` agreed on.
    pub versions: Vec<String>,
    /// The server's `instructions`, when it gave them.
    pub instructions: Option<String>,
}

impl Handshake {
    /// Whether the server speaks both eras: a modern one whose `server/discover` lists `2025-11-25` too.
    pub fn speaks_both(&self) -> bool {
        self.era == Era::Modern && self.versions.iter().any(|version| version == LEGACY)
    }
}

/// One JSON-RPC request and what came back while it was open.
#[derive(Debug, Clone)]
pub struct Exchange {
    /// The request as it was sent.
    pub request: Value,
    /// The response, when one arrived.
    pub response: Option<Value>,
    /// The notifications the server sent while the request was open.
    pub notifications: Vec<Value>,
    /// The requests the server sent while the request was open (an elicitation, a sampling request, MCP binding 2.2.4).
    pub server_requests: Vec<Value>,
    /// Lines of stdout that are no JSON-RPC message.
    pub stray: Vec<String>,
    /// Why no response arrived.
    pub error: Option<String>,
    /// Whether the time limit ended the waiting.
    pub timed_out: bool,
    /// Whether the request is the rendering of a request by Table T9 (`false` for the raw calls of the MCP checks).
    pub rendered: bool,
    /// The era the request was sent in.
    pub era: Era,
    pub elapsed: Duration,
}

impl Exchange {
    /// `method name {arguments} -> result|error`, for a finding.
    pub fn rendering(&self) -> String {
        let params = &self.request["params"];
        let mut out = self.request["method"]
            .as_str()
            .unwrap_or_default()
            .to_string();
        if let Some(name) = params["name"].as_str() {
            out.push(' ');
            out.push_str(name);
        }
        if let Some(arguments) = params.get("arguments") {
            out.push(' ');
            out.push_str(&arguments.to_string());
        }
        let outcome = match &self.response {
            None => "no response".to_string(),
            Some(response) => match response.get("error") {
                Some(error) => format!("error {}", error["code"]),
                None if response["result"]["isError"] == true => "isError".to_string(),
                None => "result".to_string(),
            },
        };
        format!("{out} -> {outcome}")
    }

    /// The `result` of the response.
    pub fn result(&self) -> Option<&Value> {
        self.response
            .as_ref()
            .and_then(|response| response.get("result"))
    }

    /// The `error` of the response.
    pub fn rpc_error(&self) -> Option<&Value> {
        self.response
            .as_ref()
            .and_then(|response| response.get("error"))
    }

    /// The text of the response's one text block: the envelope as compact JSON (MCP binding 3.1).
    pub fn text_block(&self) -> Option<&str> {
        match self.result()?.get("content")?.as_array()?.as_slice() {
            [block] if block["type"] == "text" => block["text"].as_str(),
            _ => None,
        }
    }

    /// The `notifications/progress` among the notifications.
    pub fn progress(&self) -> Vec<&Value> {
        self.notifications
            .iter()
            .filter(|note| note["method"] == "notifications/progress")
            .collect()
    }

    /// The `progressToken` the request gave.
    pub fn token(&self) -> Option<&Value> {
        self.request["params"]["_meta"].get("progressToken")
    }
}

/// The envelope of a `tools/call` response: `structuredContent`, or the `data` of a JSON-RPC error.
pub fn documents(exchange: &Exchange) -> Vec<Value> {
    let Some(response) = &exchange.response else {
        return Vec::new();
    };
    let envelope = match response.get("error") {
        Some(error) => &error["data"],
        None => &response["result"]["structuredContent"],
    };
    if envelope.is_object() {
        vec![envelope.clone()]
    } else {
        Vec::new()
    }
}

/// A `tools/call` the rendering of Table T9 never makes, or another method, for the checks of the MCP binding alone.
#[derive(Debug, Clone, PartialEq)]
pub struct Raw {
    pub method: String,
    pub params: Map<String, Value>,
    /// The operation the call stands for, for its findings.
    pub operation: Option<String>,
}

impl Raw {
    /// A `tools/call` of `tool` with the tool arguments `arguments`.
    pub fn call(tool: &str, arguments: Value) -> Raw {
        let operation = arguments["operation"].as_str().map(str::to_string);
        let mut params = Map::new();
        params.insert("name".to_string(), json!(tool));
        params.insert("arguments".to_string(), arguments);
        Raw {
            method: "tools/call".to_string(),
            params,
            operation,
        }
    }

    /// A request of `method` with no params.
    pub fn method(method: &str) -> Raw {
        Raw {
            method: method.to_string(),
            params: Map::new(),
            operation: None,
        }
    }

    /// The same call with `params._meta.progressToken` set to `token`.
    #[must_use]
    pub fn with_token(mut self, token: Value) -> Raw {
        let meta = self.params.entry("_meta").or_insert_with(|| json!({}));
        meta["progressToken"] = token;
        self
    }
}

/// What the server printed so far: each line of stdout, in order, and whether stdout ended.
#[derive(Default)]
struct Inbox {
    lines: Vec<Line>,
    closed: bool,
}

/// One line of stdout: its JSON-RPC message, or the text that is none.
enum Line {
    Message(Value),
    Stray(String),
}

/// A server of one sequence: the process, its stdin, what it printed, and how it was met.
struct Server {
    child: Child,
    stdin: Arc<Mutex<Option<ChildStdin>>>,
    inbox: Arc<(Mutex<Inbox>, Condvar)>,
    errors: Arc<Mutex<Vec<u8>>>,
    readers: Vec<JoinHandle<()>>,
    ids: AtomicU64,
    handshake: Handshake,
}

impl Drop for Server {
    /// Stdin closes, then the process group goes, with whatever the server started in it.
    fn drop(&mut self) {
        drop(
            self.stdin
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .take(),
        );
        platform::kill_group(&self.child);
        let _killed = self.child.kill();
        let _reaped = self.child.wait();
        for reader in self.readers.drain(..) {
            let _joined = reader.join();
        }
    }
}

/// Writes one message as one line to `stdin`.
fn write_line(stdin: &Mutex<Option<ChildStdin>>, message: &Value) -> Result<(), String> {
    let mut guard = stdin.lock().unwrap_or_else(PoisonError::into_inner);
    let Some(pipe) = guard.as_mut() else {
        return Err("stdin is closed".to_string());
    };
    let mut line = message.to_string();
    line.push('\n');
    pipe.write_all(line.as_bytes())
        .and_then(|()| pipe.flush())
        .map_err(|error| format!("the server's stdin: {error}"))
}

/// Reads the server's stdout line by line into `inbox`; a request of the server is answered with a JSON-RPC error at
/// once (the checker grants no elicitation, sampling or roots, MCP binding 2.2.4) and kept for the checks.
fn read_stdout(
    stdout: impl Read + Send + 'static,
    inbox: Arc<(Mutex<Inbox>, Condvar)>,
    stdin: Arc<Mutex<Option<ChildStdin>>>,
) -> JoinHandle<()> {
    thread::spawn(move || {
        let mut reader = BufReader::new(stdout);
        loop {
            let mut bytes = Vec::new();
            match reader.read_until(b'\n', &mut bytes) {
                Ok(0) | Err(_) => break,
                Ok(_) => {}
            }
            let text = String::from_utf8_lossy(&bytes).trim_end().to_string();
            if text.is_empty() {
                continue;
            }
            let line = match serde_json::from_str::<Value>(&text) {
                Ok(message) if message.is_object() => {
                    if message.get("method").is_some() && message.get("id").is_some() {
                        let refusal = json!({"jsonrpc": "2.0", "id": message["id"], "error": {"code": -32601, "message": "the checker answers no server request"}});
                        let _written = write_line(&stdin, &refusal);
                    }
                    Line::Message(message)
                }
                _ => Line::Stray(text),
            };
            let (lock, ready) = &*inbox;
            lock.lock()
                .unwrap_or_else(PoisonError::into_inner)
                .lines
                .push(line);
            ready.notify_all();
        }
        let (lock, ready) = &*inbox;
        lock.lock().unwrap_or_else(PoisonError::into_inner).closed = true;
        ready.notify_all();
    })
}

/// Reads `source` into `sink` until it ends.
fn collect(mut source: impl Read + Send + 'static, sink: Arc<Mutex<Vec<u8>>>) -> JoinHandle<()> {
    thread::spawn(move || {
        let mut chunk = [0u8; 8192];
        while let Ok(read) = source.read(&mut chunk) {
            if read == 0 {
                break;
            }
            sink.lock()
                .unwrap_or_else(PoisonError::into_inner)
                .extend_from_slice(&chunk[..read]);
        }
    })
}

/// The last lines of what a process printed, for an error.
fn tail(bytes: &Mutex<Vec<u8>>) -> String {
    let bytes = bytes.lock().unwrap_or_else(PoisonError::into_inner);
    let text = String::from_utf8_lossy(&bytes);
    let lines: Vec<&str> = text.lines().rev().take(5).collect();
    lines.into_iter().rev().collect::<Vec<_>>().join(" | ")
}

/// The `_meta` every modern request carries (MCP `2026-07-28`, versioning).
fn modern_meta() -> Map<String, Value> {
    let mut meta = Map::new();
    meta.insert(
        "io.modelcontextprotocol/protocolVersion".to_string(),
        json!(MODERN),
    );
    meta.insert(
        "io.modelcontextprotocol/clientCapabilities".to_string(),
        json!({}),
    );
    meta.insert(
        "io.modelcontextprotocol/clientInfo".to_string(),
        json!({"name": "atip-check", "version": env!("CARGO_PKG_VERSION")}),
    );
    meta
}

impl Server {
    /// Sends `method` with `params` and waits up to `limit` for its response, keeping what the server sent meanwhile.
    fn exchange(
        &self,
        method: &str,
        mut params: Map<String, Value>,
        limit: Duration,
        rendered: bool,
    ) -> Exchange {
        if self.handshake.era == Era::Modern {
            let meta = params.entry("_meta").or_insert_with(|| json!({}));
            if let Some(meta) = meta.as_object_mut() {
                for (name, value) in modern_meta() {
                    meta.entry(name).or_insert(value);
                }
            }
        }
        self.raw_exchange(method, params, limit, rendered)
    }

    /// [`Server::exchange`] as it is, without the modern `_meta`.
    fn raw_exchange(
        &self,
        method: &str,
        params: Map<String, Value>,
        limit: Duration,
        rendered: bool,
    ) -> Exchange {
        let id = self.ids.fetch_add(1, Ordering::Relaxed) + 1;
        let request = json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params});
        let started = Instant::now();
        let (lock, ready) = &*self.inbox;
        let mark = lock
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .lines
            .len();
        let mut exchange = Exchange {
            request,
            response: None,
            notifications: Vec::new(),
            server_requests: Vec::new(),
            stray: Vec::new(),
            error: None,
            timed_out: false,
            rendered,
            era: self.handshake.era,
            elapsed: Duration::ZERO,
        };
        if let Err(error) = write_line(&self.stdin, &exchange.request) {
            exchange.error = Some(error);
            exchange.elapsed = started.elapsed();
            return exchange;
        }
        let mut inbox = lock.lock().unwrap_or_else(PoisonError::into_inner);
        let end = loop {
            let found = inbox.lines[mark..].iter().position(|line| {
                matches!(line, Line::Message(message)
                    if message.get("method").is_none() && message["id"] == json!(id))
            });
            if let Some(at) = found {
                break mark + at + 1;
            }
            if inbox.closed {
                exchange.error = Some("the server's stdout ended before the response".to_string());
                break inbox.lines.len();
            }
            let left = limit.saturating_sub(started.elapsed());
            if left.is_zero() {
                exchange.timed_out = true;
                exchange.error = Some(format!("no response within {} s", limit.as_secs()));
                break inbox.lines.len();
            }
            inbox = ready
                .wait_timeout(inbox, left)
                .unwrap_or_else(PoisonError::into_inner)
                .0;
        };
        for line in &inbox.lines[mark..end] {
            match line {
                Line::Stray(text) => exchange.stray.push(text.clone()),
                Line::Message(message) if message.get("method").is_none() => {
                    if message["id"] == json!(id) {
                        exchange.response = Some(message.clone());
                    }
                }
                Line::Message(message) if message.get("id").is_some() => {
                    exchange.server_requests.push(message.clone());
                }
                Line::Message(message) => exchange.notifications.push(message.clone()),
            }
        }
        exchange.elapsed = started.elapsed();
        exchange
    }

    /// Sends the notification `method`.
    fn notify(&self, method: &str) -> Result<(), String> {
        write_line(&self.stdin, &json!({"jsonrpc": "2.0", "method": method}))
    }
}

/// What every request of a run shares: the runner, the `serve` entry, the probe, the era and the catalog.
struct Context<'a> {
    runner: &'a Runner,
    serve: &'a McpServe,
    probe: Option<&'a Request>,
    era: &'a OnceLock<Era>,
    effects: &'a BTreeMap<String, String>,
}

impl Context<'_> {
    /// Starts the server in the sequence at `root` and meets it in `era`, else in the era found first in the run, else
    /// in the one its answer to `server/discover` shows.
    fn start(
        &self,
        root: &Path,
        env: &[(String, String)],
        empty: bool,
        era: Option<Era>,
    ) -> Result<Server, RunError> {
        let mut call = Call::new(self.serve.argv.iter().cloned());
        call.env = self
            .serve
            .env
            .iter()
            .map(|(name, value)| (name.clone(), value.clone()))
            .chain(env.iter().cloned())
            .collect();
        call.empty = empty;
        let mut command = self.runner.command(&call, root);
        command.stdin(Stdio::piped()).stdout(Stdio::piped());
        let mut child = crate::exec::spawn(&mut command)
            .map_err(|error| RunError::Spawn(format!("the MCP server: {error}")))?;
        let stdin = Arc::new(Mutex::new(child.stdin.take()));
        let inbox = Arc::new((Mutex::new(Inbox::default()), Condvar::new()));
        let errors = Arc::new(Mutex::new(Vec::new()));
        let mut readers = Vec::new();
        if let Some(stdout) = child.stdout.take() {
            readers.push(read_stdout(stdout, Arc::clone(&inbox), Arc::clone(&stdin)));
        }
        if let Some(stderr) = child.stderr.take() {
            readers.push(collect(stderr, Arc::clone(&errors)));
        }
        let mut server = Server {
            child,
            stdin,
            inbox,
            errors,
            readers,
            ids: AtomicU64::new(0),
            handshake: Handshake {
                era: Era::Legacy,
                versions: Vec::new(),
                instructions: None,
            },
        };
        let wanted = era.or_else(|| self.era.get().copied());
        server.handshake = self.meet(&server, wanted)?;
        if era.is_none() {
            let _first = self.era.set(server.handshake.era);
        }
        Ok(server)
    }

    /// The handshake with `server`: `server/discover` unless the era is known to be `Legacy`, then `initialize` for a
    /// server of that era.
    fn meet(&self, server: &Server, era: Option<Era>) -> Result<Handshake, RunError> {
        let limit = self.runner.timeout();
        let ended = |what: &str| {
            RunError::Spawn(format!("the MCP server {what}: {}", tail(&server.errors)))
        };
        if era != Some(Era::Legacy) {
            let mut params = Map::new();
            params.insert("_meta".to_string(), Value::Object(modern_meta()));
            let probe = server.raw_exchange(
                "server/discover",
                params,
                if era == Some(Era::Modern) {
                    limit
                } else {
                    limit.min(PROBE_LIMIT)
                },
                false,
            );
            if let Some(result) = probe.result() {
                let versions: Vec<String> = result["supportedVersions"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|version| version.as_str().map(str::to_string))
                    .collect();
                if !versions.iter().any(|version| version == MODERN) {
                    return Err(ended(&format!(
                        "speaks {versions:?} and the checker speaks {MODERN} and {LEGACY}"
                    )));
                }
                return Ok(Handshake {
                    era: Era::Modern,
                    versions,
                    instructions: result["instructions"].as_str().map(str::to_string),
                });
            }
            if probe
                .rpc_error()
                .is_some_and(|error| error["code"] == UNSUPPORTED_PROTOCOL_VERSION)
            {
                return Err(ended(&format!(
                    "does not speak {MODERN}: it answered server/discover with UnsupportedProtocolVersion"
                )));
            }
            if probe.response.is_none()
                && probe.error.as_deref().is_some_and(|e| e.contains("ended"))
            {
                return Err(ended("ended before it answered server/discover"));
            }
            if era == Some(Era::Modern) {
                return Err(ended(&format!(
                    "answered server/discover without a result in {MODERN}"
                )));
            }
        }
        let mut params = Map::new();
        params.insert("protocolVersion".to_string(), json!(LEGACY));
        params.insert("capabilities".to_string(), json!({}));
        params.insert(
            "clientInfo".to_string(),
            json!({"name": "atip-check", "version": env!("CARGO_PKG_VERSION")}),
        );
        let initialized = server.raw_exchange("initialize", params, limit, false);
        let Some(result) = initialized.result() else {
            return Err(ended(&format!(
                "answered neither server/discover ({MODERN}) nor initialize ({LEGACY}): {}",
                initialized
                    .error
                    .clone()
                    .unwrap_or_else(|| initialized.rendering())
            )));
        };
        let version = result["protocolVersion"].as_str().unwrap_or_default();
        if version != LEGACY {
            return Err(ended(&format!(
                "agreed on protocolVersion {version:?} in initialize; the checker speaks {LEGACY} there"
            )));
        }
        let instructions = result["instructions"].as_str().map(str::to_string);
        server
            .notify("notifications/initialized")
            .map_err(|error| ended(&error))?;
        Ok(Handshake {
            era: Era::Legacy,
            versions: vec![LEGACY.to_string()],
            instructions,
        })
    }

    /// The `tools/call` of `request` by Table T9: the tool of its operation's effect (`read` for an id the catalog does
    /// not hold), `{operation, arguments}`; a request that names no operation leaves `operation` out.
    fn params(&self, request: &Request) -> Map<String, Value> {
        let tool = self
            .effects
            .get(&request.operation)
            .map_or("read", String::as_str);
        let mut inner = Map::new();
        if !request.operation.is_empty() {
            inner.insert("operation".to_string(), json!(request.operation));
        }
        inner.insert(
            "arguments".to_string(),
            Value::Object(request.arguments.clone()),
        );
        let mut params = Map::new();
        params.insert("name".to_string(), json!(tool));
        params.insert("arguments".to_string(), Value::Object(inner));
        params
    }

    /// The answer of an exchange for the request `operation` with `arguments`.
    fn answer(
        operation: Option<String>,
        arguments: Map<String, Value>,
        exchange: Exchange,
        sequence: usize,
    ) -> Answer {
        let documents = documents(&exchange);
        Answer {
            operation,
            arguments,
            batch: None,
            documents,
            transport: Transport::Mcp(Box::new(exchange)),
            changes: Vec::new(),
            remote_after: None,
            sequence,
            context: None,
        }
    }

    /// Sends `request` to the server of sequence `number`; with `measured`, what it changed in the copy is measured when
    /// it was refused or asks for it, and the probe reads the remote state after a refusal.
    fn send_in(
        &self,
        server: &Server,
        number: usize,
        request: &Request,
        measured: bool,
    ) -> Result<Answer, RunError> {
        let before = if measured {
            Some(self.runner.snapshot(number)?)
        } else {
            None
        };
        let exchange = server.exchange(
            "tools/call",
            self.params(request),
            self.runner.timeout(),
            true,
        );
        let operation = (!request.operation.is_empty()).then(|| request.operation.clone());
        let mut answer = Self::answer(operation, request.arguments.clone(), exchange, number);
        if let Some(before) = before {
            if answer.refused() || request.measure || request.state == State::Empty {
                answer.changes = changed(&before, &self.runner.snapshot(number)?);
            }
            if answer.refused() {
                if let Some(probe) = self.probe {
                    let probed = server.exchange(
                        "tools/call",
                        self.params(probe),
                        self.runner.timeout(),
                        true,
                    );
                    answer.remote_after = documents(&probed)
                        .first()
                        .and_then(|probe| probe.get("data").cloned());
                }
            }
        }
        Ok(answer)
    }

    /// Sends `request` in a fresh sequence of its own, `number`, made now, with a server of its own.
    fn send_fresh(&self, number: usize, request: &Request) -> Result<(Answer, Server), RunError> {
        let empty = matches!(request.state, State::Empty | State::WithoutSetup);
        let root = self.runner.make(number, empty)?;
        let server = self.start(&root, &request.env, request.state == State::Empty, None)?;
        let answer = self.send_in(&server, number, request, true)?;
        Ok((answer, server))
    }
}

/// The request the document rules judge a raw `tools/call` with `params` against, by the resolution order of MCP
/// binding 2.1.2: none before an operation is named; the id written, to judge `expected` at, for one the catalog does not
/// hold; the operation and its input document once it resolved, the operation alone when `arguments` is no object.
fn context_of(
    catalog: Option<&atip::Catalog>,
    params: &Map<String, Value>,
) -> Option<atip::check::Request> {
    let none = atip::check::Request::default();
    let tool_arguments = &params.get("arguments").cloned().unwrap_or(Value::Null);
    let named = params
        .get("name")
        .and_then(Value::as_str)
        .and_then(atip::mcp::tool_effect);
    let (Some(_), Some(operation)) = (named, tool_arguments["operation"].as_str()) else {
        return None;
    };
    let Some(document) = catalog.and_then(|catalog| catalog.operation(operation)) else {
        return Some(atip::check::Request {
            attempted: Some(operation.to_string()),
            ..none
        });
    };
    let given = tool_arguments.get("arguments");
    let same_tool = document["effect"].as_str() == params.get("name").and_then(Value::as_str);
    if same_tool && given.is_some_and(|given| !given.is_object()) {
        return Some(atip::check::Request {
            operation: Some(operation.to_string()),
            ..none
        });
    }
    Some(atip::check::Request {
        operation: Some(operation.to_string()),
        attempted: Some(operation.to_string()),
        arguments: given
            .and_then(Value::as_object)
            .cloned()
            .unwrap_or_default(),
        batch: None,
    })
}

/// The MCP driver over one binary and one fixture.
pub struct McpDriver {
    runner: Runner,
    serve: McpServe,
    probe: Option<Request>,
    /// The era every server of the run is met in, once the first one showed it.
    era: OnceLock<Era>,
    /// The effect of each operation of the catalog: the tool a request goes through.
    effects: BTreeMap<String, String>,
    catalog: Option<atip::Catalog>,
    /// The servers still running, by sequence: the kept ones, the shared one, and the last one until the next request.
    servers: BTreeMap<usize, Server>,
    kept: BTreeSet<usize>,
    shared: Option<usize>,
}

impl std::fmt::Debug for McpDriver {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("McpDriver")
            .field("servers", &self.servers.keys().collect::<Vec<_>>())
            .finish_non_exhaustive()
    }
}

impl Drop for McpDriver {
    /// Every server is stopped before the runner removes the copies they run in.
    fn drop(&mut self) {
        self.servers.clear();
    }
}

impl McpDriver {
    /// The driver of `bin`: runs the fixture's `prepare` programs into the template, then its `setup` requests through a
    /// server started there, with up to `jobs` sequences at once.
    ///
    /// # Errors
    /// When the fixture has no `serve.mcp` entry, a `prepare` program or a `setup` request fails, the server cannot be
    /// started or met, or the scratch space cannot be made.
    pub fn new(bin: &Path, fixture: &Fixture, jobs: usize) -> Result<Self, RunError> {
        let serve = fixture.serve.mcp.clone().ok_or_else(|| {
            RunError::Fixture(
                "the MCP binding starts the tool as an MCP server over stdio: the fixture needs a serve.mcp entry"
                    .to_string(),
            )
        })?;
        let setting = Setting {
            env: fixture.env.clone(),
            timeout: fixture.timeout,
            prepare: fixture.prepare.clone(),
            setup: Vec::new(),
            probe: None,
        };
        let mut runner = Runner::new(bin, &setting)?.with_jobs(jobs);
        let era = OnceLock::new();
        let effects = BTreeMap::new();
        if !fixture.setup.is_empty() {
            let template = runner.template_root().to_path_buf();
            let context = Context {
                runner: &runner,
                serve: &serve,
                probe: None,
                era: &era,
                effects: &effects,
            };
            let server = context.start(&template, &[], false, None)?;
            // Before discovery the effects are unknown: each setup request goes through the tool its answer names.
            for invocation in &fixture.setup {
                let request = Request::step(&invocation.step());
                let mut answer = None;
                for tool in atip::mcp::TOOLS.map(atip::mcp::tool_name) {
                    let mut params = context.params(&request);
                    params.insert("name".to_string(), json!(tool));
                    let exchange = server.exchange("tools/call", params, runner.timeout(), true);
                    let found = Context::answer(
                        Some(request.operation.clone()),
                        request.arguments.clone(),
                        exchange,
                        0,
                    );
                    let wrong = found.reason() == Some("WRONG_TOOL");
                    answer = Some(found);
                    if !wrong {
                        break;
                    }
                }
                let answer = answer.expect("three tools");
                if !answer.succeeded() {
                    return Err(RunError::Setup(format!(
                        "the setup request {} answered {}",
                        answer.describe(),
                        answer.outcome_words()
                    )));
                }
            }
            drop(server);
            runner.retake_template()?;
        }
        Ok(Self {
            runner,
            serve,
            probe: fixture
                .probe
                .as_ref()
                .map(|probe| Request::step(&probe.step())),
            era,
            effects,
            catalog: None,
            servers: BTreeMap::new(),
            kept: BTreeSet::new(),
            shared: None,
        })
    }

    fn context(&self) -> Context<'_> {
        Context {
            runner: &self.runner,
            serve: &self.serve,
            probe: self.probe.as_ref(),
            era: &self.era,
            effects: &self.effects,
        }
    }

    /// Stops the servers of the sequences no later request continues: a new request is starting.
    fn settle(&mut self) {
        let keep: BTreeSet<usize> = self.kept.iter().copied().chain(self.shared).collect();
        self.servers.retain(|number, _| keep.contains(number));
    }

    /// The server of the shared sequence, started at the first request that needs it.
    fn shared_server(&mut self) -> Result<usize, RunError> {
        let (number, root, _) = self.runner.shared_sequence()?;
        if !self.servers.contains_key(&number) {
            let server = self.context().start(&root, &[], false, None)?;
            self.servers.insert(number, server);
        }
        self.shared = Some(number);
        Ok(number)
    }

    /// A server in a fresh copy of the state, met in `era` (the run's when `None`): its sequence number.
    fn fresh_server(&mut self, era: Option<Era>) -> Result<usize, RunError> {
        self.settle();
        let (number, root) = self.runner.open(false)?;
        let server = self.context().start(&root, &[], false, era)?;
        self.servers.insert(number, server);
        Ok(number)
    }

    /// How the server of the shared sequence was met: the run's era, the revisions it speaks, its `instructions`.
    ///
    /// # Errors
    /// As [`Driver::send`].
    pub fn handshake(&mut self) -> Result<Handshake, RunError> {
        let number = self.shared_server()?;
        Ok(self.servers[&number].handshake.clone())
    }

    /// How a server met in `era` in a fresh copy introduces itself.
    ///
    /// # Errors
    /// As [`Driver::send`], and when the server does not speak `era`.
    pub fn handshake_in(&mut self, era: Era) -> Result<Handshake, RunError> {
        let number = self.fresh_server(Some(era))?;
        Ok(self.servers[&number].handshake.clone())
    }

    /// Sends the request `raw` of another method than `tools/call` (`tools/list`) in `state` and returns the exchange.
    ///
    /// # Errors
    /// As [`Driver::send`].
    pub fn rpc(&mut self, raw: &Raw, state: State, era: Option<Era>) -> Result<Exchange, RunError> {
        let number = if state == State::Shared && era.is_none() {
            self.shared_server()?
        } else {
            self.fresh_server(era)?
        };
        Ok(self.servers[&number].exchange(
            &raw.method,
            raw.params.clone(),
            self.runner.timeout(),
            false,
        ))
    }

    /// Sends the `tools/call` `raw` in `state` (a fresh copy, or the shared one), met in `era` (the run's when `None`):
    /// the call the rendering never makes, as it is. A refusal in a fresh copy is measured.
    ///
    /// # Errors
    /// As [`Driver::send`].
    pub fn send_raw(
        &mut self,
        raw: &Raw,
        state: State,
        era: Option<Era>,
    ) -> Result<Rc<Answer>, RunError> {
        let number = if state == State::Shared && era.is_none() {
            self.shared_server()?
        } else {
            self.fresh_server(era)?
        };
        let measured = state != State::Shared;
        let before = if measured {
            Some(self.runner.snapshot(number)?)
        } else {
            None
        };
        let server = &self.servers[&number];
        let exchange = server.exchange(
            &raw.method,
            raw.params.clone(),
            self.runner.timeout(),
            false,
        );
        let tool_arguments = raw.params.get("arguments");
        let arguments = tool_arguments
            .and_then(|arguments| arguments.get("arguments"))
            .and_then(Value::as_object)
            .cloned()
            .unwrap_or_default();
        let mut answer = Context::answer(raw.operation.clone(), arguments, exchange, number);
        answer.context = Some(context_of(self.catalog.as_ref(), &raw.params));
        if let Some(before) = before {
            if answer.refused() {
                answer.changes = changed(&before, &self.runner.snapshot(number)?);
            }
        }
        Ok(Rc::new(answer))
    }

    /// Sends `request`, rendered by Table T9, in a fresh copy to a server met in `era`.
    ///
    /// # Errors
    /// As [`Driver::send`], and when the server does not speak `era`.
    pub fn send_in_era(&mut self, request: &Request, era: Era) -> Result<Rc<Answer>, RunError> {
        let number = self.fresh_server(Some(era))?;
        let context = self.context();
        let answer = context.send_in(&self.servers[&number], number, request, true)?;
        Ok(Rc::new(answer))
    }
}

impl Driver for McpDriver {
    fn binding(&self) -> atip::Binding {
        atip::Binding::Mcp
    }

    fn send(&mut self, request: &Request) -> Result<Rc<Answer>, RunError> {
        if request.state == State::Shared {
            let number = self.shared_server()?;
            let context = self.context();
            let answer = context.send_in(&self.servers[&number], number, request, false)?;
            return Ok(Rc::new(answer));
        }
        self.settle();
        let empty = matches!(request.state, State::Empty | State::WithoutSetup);
        let (number, root) = self.runner.open(empty)?;
        let context = self.context();
        let server = context.start(&root, &request.env, request.state == State::Empty, None)?;
        let answer = context.send_in(&server, number, request, true)?;
        self.servers.insert(number, server);
        Ok(Rc::new(answer))
    }

    fn send_many(&mut self, requests: &[Request]) -> Result<Vec<Rc<Answer>>, RunError> {
        self.settle();
        // The first server shows the era before the others start alongside it.
        if self.era.get().is_none() {
            let _shared = self.shared_server()?;
        }
        let first = self.runner.reserve_many(requests.len());
        let context = self.context();
        let run_one = |at: usize| -> Result<Answer, RunError> {
            let number = first + at;
            let result = context
                .send_fresh(number, &requests[at])
                .map(|(answer, _server)| answer);
            context.runner.release_now(number);
            result
        };
        let jobs = self.runner.jobs().min(requests.len()).max(1);
        let slots: Vec<Mutex<Option<Result<Answer, RunError>>>> =
            requests.iter().map(|_| Mutex::new(None)).collect();
        let next = AtomicUsize::new(0);
        thread::scope(|scope| {
            for _ in 0..jobs {
                scope.spawn(|| loop {
                    let at = next.fetch_add(1, Ordering::Relaxed);
                    if at >= requests.len() {
                        break;
                    }
                    let result = run_one(at);
                    *slots[at].lock().unwrap_or_else(PoisonError::into_inner) = Some(result);
                });
            }
        });
        slots
            .into_iter()
            .map(|slot| {
                slot.into_inner()
                    .unwrap_or_else(PoisonError::into_inner)
                    .unwrap_or_else(|| {
                        Err(RunError::Spawn(
                            "a request thread ended before its request".to_string(),
                        ))
                    })
                    .map(Rc::new)
            })
            .collect()
    }

    fn send_after(&mut self, earlier: &Answer, request: &Request) -> Result<Rc<Answer>, RunError> {
        let number = earlier.sequence;
        let context = self.context();
        let server = self.servers.get(&number).unwrap_or_else(|| {
            panic!("sequence {number} was not kept: a request that continues a sequence needs `Driver::keep`")
        });
        let answer = context.send_in(server, number, request, true)?;
        Ok(Rc::new(answer))
    }

    fn send_together(&mut self, requests: &[Request]) -> Result<Vec<Rc<Answer>>, RunError> {
        self.settle();
        let (number, root) = self.runner.open(false)?;
        let context = self.context();
        let env = requests
            .first()
            .map_or_default(|request| request.env.clone());
        let server = context.start(&root, &env, false, None)?;
        let answers: Vec<Result<Answer, RunError>> = thread::scope(|scope| {
            let handles: Vec<_> = requests
                .iter()
                .map(|request| scope.spawn(|| context.send_in(&server, number, request, false)))
                .collect();
            handles
                .into_iter()
                .map(|handle| {
                    handle.join().unwrap_or_else(|_| {
                        Err(RunError::Spawn("a request thread panicked".to_string()))
                    })
                })
                .collect()
        });
        self.servers.insert(number, server);
        answers
            .into_iter()
            .map(|answer| answer.map(Rc::new))
            .collect()
    }

    fn keep(&mut self, answer: &Answer) {
        self.kept.insert(answer.sequence);
        self.runner.keep(answer.sequence);
    }

    fn state_of(&self, answer: &Answer) -> Result<String, RunError> {
        self.runner.fingerprint(answer.sequence)
    }

    /// Table T3 on MCP (MCP binding 4.1): a call of an umbrella tool answers a result, `isError: true` exactly when `ok`
    /// is `false` (`isError` omitted is `false`); only an unknown tool name answers a JSON-RPC error, `-32602`, which
    /// `L0.mcp-unknown-tool` owns.
    fn outcome_problems(&self, answer: &Answer) -> Vec<String> {
        let Some(exchange) = answer.mcp() else {
            return Vec::new();
        };
        let Some(ok) = answer.ok() else {
            return Vec::new();
        };
        let Some(result) = exchange.result() else {
            return Vec::new();
        };
        let is_error = result["isError"] == true;
        if result.get("isError").is_some_and(|flag| !flag.is_boolean()) {
            return vec![format!("isError is {}, not a boolean", result["isError"])];
        }
        if ok && is_error {
            vec![
                "isError: true with ok: Table T3 makes a success isError false or omitted"
                    .to_string(),
            ]
        } else if !ok && !is_error {
            vec![format!(
                "isError is not true with {}: Table T3 makes every failure isError: true",
                answer.outcome_words()
            )]
        } else {
            Vec::new()
        }
    }

    fn set_catalog(&mut self, catalog: &atip::Catalog) {
        self.effects = catalog
            .operation_ids()
            .into_iter()
            .filter_map(|id| {
                catalog
                    .operation(id)
                    .and_then(|op| op["effect"].as_str())
                    .map(|effect| (id.to_string(), effect.to_string()))
            })
            .collect();
        self.catalog = Some(catalog.clone());
    }

    fn mcp(&mut self) -> Option<&mut McpDriver> {
        Some(self)
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::{context_of, documents, Era, Exchange};

    fn exchange(response: serde_json::Value) -> Exchange {
        Exchange {
            request: json!({"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "read"}}),
            response: Some(response),
            notifications: Vec::new(),
            server_requests: Vec::new(),
            stray: Vec::new(),
            error: None,
            timed_out: false,
            rendered: true,
            era: Era::Legacy,
            elapsed: std::time::Duration::ZERO,
        }
    }

    #[test]
    fn the_envelope_is_structured_content_or_the_data_of_an_error() {
        let ok = exchange(
            json!({"jsonrpc": "2.0", "id": 1, "result": {"structuredContent": {"ok": true}, "content": [{"type": "text", "text": "{\"ok\":true}"}]}}),
        );
        assert_eq!(documents(&ok), [json!({"ok": true})]);
        assert_eq!(ok.text_block(), Some("{\"ok\":true}"));
        let unknown = exchange(
            json!({"jsonrpc": "2.0", "id": 1, "error": {"code": -32602, "message": "x", "data": {"ok": false}}}),
        );
        assert_eq!(documents(&unknown), [json!({"ok": false})]);
        assert!(documents(&exchange(json!({"jsonrpc": "2.0", "id": 1, "result": {}}))).is_empty());
    }

    #[test]
    fn a_raw_call_is_judged_as_far_as_it_resolved() {
        let mut catalog = atip::Catalog::new("fake", "1.0.0");
        catalog.insert(
            json!({"kind": "tree", "binding": "mcp", "level": "L1", "operations": [
            {"operation": "item_purge", "summary": "Purge", "effect": "destructive"}]}),
        );
        catalog.insert(json!({"kind": "operation", "operation": "item_purge", "summary": "Purge", "effect": "destructive"}));
        let params = |value: serde_json::Value| value.as_object().cloned().expect("an object");
        let context = |value| context_of(Some(&catalog), &params(value));
        assert_eq!(context(json!({"name": "read", "arguments": {}})), None);
        let unknown = context(json!({"name": "read", "arguments": {"operation": "nosuch"}}))
            .expect("a request");
        assert_eq!(unknown.attempted.as_deref(), Some("nosuch"));
        let wrong = context(
            json!({"name": "read", "arguments": {"operation": "item_purge", "arguments": []}}),
        )
        .expect("a request");
        assert_eq!(wrong.operation.as_deref(), Some("item_purge"));
        assert_eq!(wrong.attempted.as_deref(), Some("item_purge"));
        let not_object = context(json!({"name": "destructive", "arguments": {"operation": "item_purge", "arguments": []}})).expect("a request");
        assert_eq!(
            (not_object.operation.as_deref(), not_object.attempted),
            (Some("item_purge"), None)
        );
    }
}
