//! The drivers: how the checks talk to a tool (proposal atip-2 6.2).
//!
//! Every check of the core is written once against [`Driver`]: it sends a [`Request`] `{operation, arguments}` and
//! receives an [`Answer`]: the documents the tool answered (one envelope, or the lines of a stream) and the facts of the
//! transport they came over ([`Transport`]). A driver renders the request by its binding's rule, starts the tool in a fresh
//! copy of the fixture state (or continues the copy an earlier answer left), and judges its binding's outcome signal
//! ([`Driver::outcome_problems`], Table T3).
//!
//! One driver exists, [`cli::CliDriver`]: argv by Table T9, then stdout, stderr and the exit status. The checks of a
//! binding alone reach its driver through [`Driver::cli`]. An HTTP driver (a `POST` per request, the status and the body)
//! and an MCP driver (`tools/call` of the umbrella tool of the operation's effect, `structuredContent` and `isError`) are
//! the next ones (proposal atip-2 7.2 steps 7 and 8); they add a [`Transport`] variant each and change no core check.

pub mod cli;

use std::rc::Rc;

use serde_json::{json, Map, Value};

use crate::exec::RunError;
use crate::report::Detail;

pub use cli::CliDriver;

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
    pub fn cli(&self) -> &crate::exec::Outcome {
        let Transport::Cli(outcome) = &self.transport;
        outcome
    }

    /// The request the document rules of `atip::check` judge the answer against.
    pub fn request(&self) -> atip::check::Request {
        atip::check::Request {
            operation: self.operation.clone(),
            arguments: self.arguments.clone(),
            batch: self.batch.clone(),
        }
    }

    /// How the answer reads in a finding: the request, and what the transport sent.
    pub fn detail(&self, kind: &'static str, message: impl Into<String>) -> Detail {
        let mut detail = Detail::new(kind, message).with_argv(&self.cli().call.argv);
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
            None => self.cli().call.argv.join(" "),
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
            None => match self.cli().exit {
                crate::exec::Exit::TimedOut => "no envelope: ran over the time limit".to_string(),
                exit => format!("no envelope (exit {exit:?})"),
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

    /// The CLI driver, for the checks of the CLI binding alone.
    fn cli(&mut self) -> Option<&mut CliDriver> {
        None
    }
}
