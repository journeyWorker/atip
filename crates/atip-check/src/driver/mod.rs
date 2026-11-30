//! The drivers: how the checks talk to a tool (proposal atip-2 6.2).
//!
//! Every check of the core is written once against [`Driver`]: it sends a [`Request`] `{operation, arguments}` and
//! receives an [`Answer`]: the documents the tool answered (one envelope, or the lines of a stream) and the facts of the
//! transport they came over ([`Transport`]). A driver renders the request by its binding's rule, starts the tool in a fresh
//! copy of the fixture state (or continues the copy an earlier answer left), and judges its binding's outcome signal
//! ([`Driver::outcome_problems`], Table T3).
//!
//! Two drivers exist. [`cli::CliDriver`]: argv by Table T9, then stdout, stderr and the exit status.
//! [`http::HttpDriver`]: the tool started as a server per sequence, a `POST {base}/<words>` per request by Table T9,
//! then the status, the headers and the body (an event stream read event by event). The checks of a binding alone reach
//! its driver through [`Driver::cli`] or [`Driver::http`]. The MCP driver (`tools/call` of the umbrella tool of the
//! operation's effect, `structuredContent` and `isError`) is the next one (proposal atip-2 7.2 step 8); it adds a
//! [`Transport`] variant and changes no core check.

pub mod cli;
pub mod http;

use std::rc::Rc;

use serde_json::{json, Map, Value};

use crate::exec::RunError;
use crate::report::Detail;

pub use cli::CliDriver;
pub use http::HttpDriver;

/// Which copy of the fixture state a request runs in.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum State {
    /// A fresh copy of its own.
    Fresh,
    /// The one copy every shared request of the run uses (the interface mode, whose requests write nothing by contract).
    Shared,
    /// An empty directory and `HOME` and a minimal environment: no fixture state and no fixture variables
    /// (`schema` answers without state, core 12.2.1).
    Empty,
    /// An empty directory and `HOME` with the fixture's variables: the state before `setup` (the stateless checks of
    /// core 4.4 read no state).
    WithoutSetup,
}

/// One request: an operation id and its input document, and how it runs. An empty `operation` names no operation (a bare
/// request, core 4.1.2).
#[derive(Debug, Clone, PartialEq)]
pub struct Request {
    pub operation: String,
    pub arguments: Map<String, Value>,
    pub state: State,
    /// Variables added to the environment (a worker's outcome, core 9).
    pub env: Vec<(String, String)>,
    /// Measure what the request changed whatever its outcome; a refusal is always measured.
    pub measure: bool,
    /// The request of an operation that does not end on its own (`notRun`): its answer is read up to its first
    /// document, then the request is ended.
    pub served: bool,
}

impl Request {
    /// `operation` with `arguments`, in a fresh copy.
    pub fn new(operation: impl Into<String>, arguments: Map<String, Value>) -> Self {
        Self {
            operation: operation.into(),
            arguments,
            state: State::Fresh,
            env: Vec::new(),
            measure: false,
            served: false,
        }
    }

    /// The request of a step.
    pub fn step(step: &atip::Step) -> Self {
        Self::new(step.operation.clone(), step.arguments.clone())
    }

    /// The same request in `state`.
    #[must_use]
    pub fn in_state(mut self, state: State) -> Self {
        self.state = state;
        self
    }

    /// The same request with the variable `name` set to `value`.
    #[must_use]
    pub fn with_env(mut self, name: &str, value: &str) -> Self {
        self.env.push((name.to_string(), value.to_string()));
        self
    }

    /// The same request, measured whatever its outcome.
    #[must_use]
    pub fn measured(mut self) -> Self {
        self.measure = true;
        self
    }

    /// The same request, read up to its first document and then ended (an operation under `notRun`).
    #[must_use]
    pub fn until_first_document(mut self) -> Self {
        self.served = true;
        self
    }

    /// The same request with the argument `name` set to `value`.
    #[must_use]
    pub fn with(mut self, name: &str, value: Value) -> Self {
        self.arguments.insert(name.to_string(), value);
        self
    }

    /// The same request without the argument `name`.
    #[must_use]
    pub fn without(mut self, name: &str) -> Self {
        self.arguments.remove(name);
        self
    }

    /// `{operation, arguments}` as JSON, for a finding.
    pub fn to_value(&self) -> Value {
        json!({"operation": self.operation, "arguments": self.arguments})
    }
}

/// The facts of the transport an answer came over.
#[derive(Debug, Clone)]
pub enum Transport {
    /// A process: argv, exit status, stdout and stderr ([`crate::exec::Outcome`]).
    Cli(Box<crate::exec::Outcome>),
    /// An HTTP exchange: the request as sent, the status, the headers and the body ([`http::Exchange`]).
    Http(Box<http::Exchange>),
}

/// What the tool answered to one request.
#[derive(Debug, Clone)]
pub struct Answer {
    /// The operation the request named, `None` when nothing tells (an argv the catalog does not resolve).
    pub operation: Option<String>,
    /// The input document the request gave.
    pub arguments: Map<String, Value>,
    /// The documents of a CLI batch, instead of `arguments`.
    pub batch: Option<Vec<Value>>,
    /// The JSON documents of the answer, in order: one envelope, or the lines of a stream.
    pub documents: Vec<Value>,
    pub transport: Transport,
    /// The paths of the directory (`./…`) and `HOME` (`~/…`) the request changed, when it was measured.
    pub changes: Vec<String>,
    /// What the probe reported after a refusal, when the fixture has one.
    pub remote_after: Option<Value>,
    /// The copy of the fixture state the request ran in.
    pub sequence: usize,
}

impl Answer {
    /// The one envelope of the answer: the only document, or the `end` line's `result` of a stream.
    pub fn envelope(&self) -> Option<&Value> {
        if self.is_stream() {
            return self
                .documents
                .last()
                .filter(|line| line["type"] == "end")
                .map(|line| &line["result"]);
        }
        match self.documents.as_slice() {
            [single] if single.get("ok").is_some() => Some(single),
            _ => None,
        }
    }

    /// Whether the answer is a stream: its first document is a `start` line.
    pub fn is_stream(&self) -> bool {
        self.documents
            .first()
            .is_some_and(|first| first["type"] == "start")
    }

    /// `ok` of the envelope.
    pub fn ok(&self) -> Option<bool> {
        self.envelope()
            .and_then(|envelope| envelope["ok"].as_bool())
    }

    /// Whether the envelope is a success.
    pub fn succeeded(&self) -> bool {
        self.ok() == Some(true)
    }

    /// `error.code` of the envelope.
    pub fn code(&self) -> Option<&str> {
        self.envelope()
            .and_then(|envelope| envelope["error"]["code"].as_str())
    }

    /// `error.field` of the envelope.
    pub fn field(&self) -> Option<&str> {
        self.envelope()
            .and_then(|envelope| envelope["error"]["field"].as_str())
    }

    /// `error.reason` of the envelope.
    pub fn reason(&self) -> Option<&str> {
        self.envelope()
            .and_then(|envelope| envelope["error"]["reason"].as_str())
    }

    /// Whether the envelope is a refusal (`error.refused: true`).
    pub fn refused(&self) -> bool {
        self.envelope()
            .is_some_and(|envelope| envelope["error"]["refused"] == true)
    }

    /// `data` of the envelope.
    pub fn data(&self) -> Option<&Value> {
        self.envelope().and_then(|envelope| envelope.get("data"))
    }

    /// `meta` of the envelope.
    pub fn meta(&self) -> &Value {
        static NULL: Value = Value::Null;
        self.envelope().map_or(&NULL, |envelope| &envelope["meta"])
    }

    /// The `n`-th step of `meta.next`.
    pub fn next(&self, n: usize) -> Option<atip::Step> {
        self.meta()["next"]
            .get(n)
            .and_then(|step| serde_json::from_value(step.clone()).ok())
    }

    /// The CLI facts of the answer.
    ///
    /// # Panics
    /// When the answer came over another binding: only the checks of the CLI binding read them.
    pub fn cli(&self) -> &crate::exec::Outcome {
        match &self.transport {
            Transport::Cli(outcome) => outcome,
            Transport::Http(_) => panic!("an HTTP answer has no CLI facts"),
        }
    }

    /// The HTTP facts of the answer, when it came over HTTP.
    pub fn http(&self) -> Option<&http::Exchange> {
        match &self.transport {
            Transport::Http(exchange) => Some(exchange),
            Transport::Cli(_) => None,
        }
    }

    /// Whether the request asked for a JSON document: on the CLI `--json`, on HTTP always.
    pub fn json_mode(&self) -> bool {
        match &self.transport {
            Transport::Cli(outcome) => outcome.call.json_mode(),
            Transport::Http(_) => true,
        }
    }

    /// Whether the answer ended without a document to expect: on the CLI a signal, the time limit or the checker's own
    /// signal; on HTTP no response, or a body read only in part.
    pub fn ended_early(&self) -> bool {
        match &self.transport {
            Transport::Cli(outcome) => {
                outcome.served
                    || matches!(
                        outcome.exit,
                        crate::exec::Exit::Signal(_) | crate::exec::Exit::TimedOut
                    )
                    || matches!(outcome.exit, crate::exec::Exit::Code(code) if code > 128 && code < 160)
            }
            Transport::Http(exchange) => exchange
                .response
                .as_ref()
                .is_none_or(|response| !response.complete),
        }
    }

    /// Whether the request ran over the time limit before its first document.
    pub fn timed_out(&self) -> bool {
        match &self.transport {
            Transport::Cli(outcome) => outcome.exit == crate::exec::Exit::TimedOut,
            Transport::Http(exchange) => exchange.timed_out,
        }
    }

    /// Whether a request of an operation that does not end ended on its own (CLI); a response always ends on HTTP.
    pub fn ended_alone(&self) -> bool {
        match &self.transport {
            Transport::Cli(outcome) => outcome.ended_alone,
            Transport::Http(_) => false,
        }
    }

    /// The bytes the documents came in: stdout on the CLI, the body on HTTP.
    pub fn raw(&self) -> &[u8] {
        match &self.transport {
            Transport::Cli(outcome) => &outcome.stdout,
            Transport::Http(exchange) => exchange
                .response
                .as_ref()
                .map_or(&[][..], |response| &response.body),
        }
    }

    /// The text the documents were read from, one document per line where the binding frames them so: stdout on the
    /// CLI, the body on HTTP, the `data` of each event of an event stream.
    pub fn document_text(&self) -> String {
        match self.http().and_then(|exchange| exchange.response.as_ref()) {
            Some(response) if response.is_event_stream() => crate::wire::events(&response.body)
                .0
                .iter()
                .filter_map(crate::wire::Event::data)
                .collect::<Vec<_>>()
                .join("\n"),
            _ => String::from_utf8_lossy(self.raw()).into_owned(),
        }
    }

    /// Whether the binding's own signal says the request was refused, whatever the envelope says: exit 2 on the CLI.
    /// HTTP has none (a refusal's status can be 5xx, HTTP binding 4.2).
    pub fn signals_refusal(&self) -> bool {
        match &self.transport {
            Transport::Cli(outcome) => outcome.exit == crate::exec::Exit::Code(2),
            Transport::Http(_) => false,
        }
    }

    /// The transport's rendering of the request: the argv words on the CLI, `METHOD target` on HTTP.
    pub fn rendering(&self) -> String {
        match &self.transport {
            Transport::Cli(outcome) => outcome.call.argv.join(" "),
            Transport::Http(exchange) => {
                format!("{} {}", exchange.request.method, exchange.request.target)
            }
        }
    }

    /// The request the document rules of `atip::check` judge the answer against. A raw HTTP request stands for a fault
    /// of the frame: whether its route resolved is that step's (judged by the HTTP checks), so it names no operation.
    pub fn request(&self) -> atip::check::Request {
        let raw = matches!(&self.transport, Transport::Http(exchange) if !exchange.rendered);
        atip::check::Request {
            operation: self.operation.clone().filter(|_| !raw),
            attempted: Some(self.operation.clone().unwrap_or_default()),
            arguments: self.arguments.clone(),
            batch: self.batch.clone(),
        }
    }

    /// How the answer reads in a finding: the request, and what the transport sent.
    pub fn detail(&self, kind: &'static str, message: impl Into<String>) -> Detail {
        let mut detail = Detail::new(kind, message);
        detail = match &self.transport {
            Transport::Cli(outcome) => detail.with_argv(&outcome.call.argv),
            Transport::Http(exchange) => detail.with_http(exchange.rendering()),
        };
        if let Some(operation) = &self.operation {
            detail =
                detail.with_request(json!({"operation": operation, "arguments": self.arguments}));
        }
        detail
    }

    /// The request in a few words, for a finding's message: the operation and its arguments, or the argv.
    pub fn describe(&self) -> String {
        match &self.operation {
            Some(operation) => format!("{operation} {}", Value::Object(self.arguments.clone())),
            None => self.rendering(),
        }
    }

    /// The envelope's error in a few words: `CODE` (`field`), or `ok`, or what came instead of an envelope.
    pub fn outcome_words(&self) -> String {
        match self.envelope() {
            Some(envelope) if envelope["ok"] == true => "ok".to_string(),
            Some(envelope) => {
                let error = &envelope["error"];
                let mut words = error["code"].as_str().unwrap_or("no code").to_string();
                if let Some(reason) = error["reason"].as_str() {
                    words.push_str(&format!(" ({reason})"));
                }
                if let Some(field) = error["field"].as_str() {
                    words.push_str(&format!(" at {field:?}"));
                }
                words
            }
            None => match &self.transport {
                Transport::Cli(outcome) => match outcome.exit {
                    crate::exec::Exit::TimedOut => {
                        "no envelope: ran over the time limit".to_string()
                    }
                    exit => format!("no envelope (exit {exit:?})"),
                },
                Transport::Http(exchange) => match &exchange.response {
                    Some(response) => format!("no envelope (status {})", response.status),
                    None => format!(
                        "no response: {}",
                        exchange.error.as_deref().unwrap_or("none arrived")
                    ),
                },
            },
        }
    }
}

/// A driver: the one way the checks reach the tool on a binding.
pub trait Driver {
    /// The binding the driver speaks.
    fn binding(&self) -> atip::Binding;

    /// Sends `request` in the copy of the state it asks for.
    ///
    /// # Errors
    /// When the tool cannot be started or the scratch space fails.
    fn send(&mut self, request: &Request) -> Result<Rc<Answer>, RunError>;

    /// Sends each of `requests` in a fresh copy of its own, as many at once as the run allows; the answers in order.
    ///
    /// # Errors
    /// As [`Driver::send`].
    fn send_many(&mut self, requests: &[Request]) -> Result<Vec<Rc<Answer>>, RunError>;

    /// Sends `request` in the copy `earlier` ran in, as that request left it. `earlier` must have been kept
    /// ([`Driver::keep`]) before the next request started.
    ///
    /// # Errors
    /// As [`Driver::send`].
    fn send_after(&mut self, earlier: &Answer, request: &Request) -> Result<Rc<Answer>, RunError>;

    /// Sends `requests` at the same moment in one fresh copy; the answers in order, none measured.
    ///
    /// # Errors
    /// As [`Driver::send`].
    fn send_together(&mut self, requests: &[Request]) -> Result<Vec<Rc<Answer>>, RunError>;

    /// Keeps the copy `answer` ran in until the run ends, for a request that continues it.
    fn keep(&mut self, answer: &Answer);

    /// The state of the copy `answer` ran in, as text: two copies with the same files give the same text.
    ///
    /// # Errors
    /// When the copy cannot be read.
    fn state_of(&self, answer: &Answer) -> Result<String, RunError>;

    /// What breaks the binding's outcome rule (Table T3) in `answer`: one line per problem.
    fn outcome_problems(&self, answer: &Answer) -> Vec<String>;

    /// Reads the tool's catalog once discovery has it (the CLI driver reads raw argv with it).
    fn set_catalog(&mut self, _catalog: &atip::Catalog) {}

    /// The CLI driver, for the checks of the CLI binding alone.
    fn cli(&mut self) -> Option<&mut CliDriver> {
        None
    }

    /// The HTTP driver, for the checks of the HTTP binding alone.
    fn http(&mut self) -> Option<&mut HttpDriver> {
        None
    }
}
