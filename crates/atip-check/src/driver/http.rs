//! The HTTP driver (HTTP binding 2 to 7; approaches/checker.md 3.4): the tool runs as a server, started by the fixture's
//! `serve` entry once per sequence in its copy of the fixture state and stopped with its process group when the
//! sequence is over; a request becomes `POST {base}/<words>` with the arguments as the JSON body (Table T9) and the
//! credential headers the fixture gives; the answer is the status, the headers and the body, an event stream read event
//! by event, with the paths the request changed as on the CLI.
//!
//! The fixture's `setup` requests are sent the same way to a server started in the template, so that every copy starts
//! from the state they built. The checks of the HTTP binding alone send requests the rendering never makes (another
//! method, another media type, a query string, a body that is not JSON, a `Content-Length` with no body, a missing or
//! invalid credential) through [`HttpDriver::send_raw`].

use std::collections::{BTreeMap, BTreeSet};
use std::io::Read;
use std::net::TcpListener;
use std::path::Path;
use std::process::{Child, Stdio};
use std::rc::Rc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use serde_json::{Map, Value};

use super::{Answer, Driver, Request, State, Transport};
use crate::exec::{Call, RunError, Runner, Setting};
use crate::fixture::{Fixture, HttpServe};
use crate::platform;
use crate::snapshot::changed;
use crate::wire::{self, Origin, Outgoing, Response, Until};

/// One request and what came back.
#[derive(Debug, Clone)]
pub struct Exchange {
    /// The request as it was sent.
    pub request: Outgoing,
    /// The response, as far as it was read; `None` when none arrived.
    pub response: Option<Response>,
    /// Why no response arrived.
    pub error: Option<String>,
    /// Whether the time limit ended the reading.
    pub timed_out: bool,
    /// Whether the request is the rendering of a request by Table T9 (`false` for the raw requests of the HTTP checks).
    pub rendered: bool,
    pub elapsed: Duration,
}

impl Exchange {
    /// `METHOD target -> status`, for a finding.
    pub fn rendering(&self) -> String {
        let status = self.response.as_ref().map_or_else(
            || "no response".to_string(),
            |response| response.status.to_string(),
        );
        format!(
            "{} {} -> {status}",
            self.request.method, self.request.target
        )
    }

    /// The status of the response.
    pub fn status(&self) -> Option<u16> {
        self.response.as_ref().map(|response| response.status)
    }
}

/// The JSON documents of a response: the body as one JSON value, or the `data` of each event of an event stream up to
/// the first that is not JSON.
pub fn documents(response: &Response) -> Vec<Value> {
    if response.is_event_stream() {
        return wire::events(&response.body)
            .0
            .iter()
            .map_while(|event| {
                event
                    .data()
                    .and_then(|data| serde_json::from_str::<Value>(&data).ok())
            })
            .collect();
    }
    serde_json::from_slice::<Value>(&response.body)
        .ok()
        .into_iter()
        .collect()
}

/// Which credential a raw request presents.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Credential {
    /// The fixture's credential headers.
    Valid,
    /// None at all.
    Absent,
    /// The fixture's credential headers with `-invalid` added to each value: a credential the deployment never issued.
    Invalid,
}

/// A request the rendering of Table T9 never makes, for the checks of the HTTP binding alone.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Raw {
    pub method: String,
    /// The path under the base (`/item/list`, `/openapi.json`), with a query string when the check wants one.
    pub target: String,
    pub content_type: Option<String>,
    pub body: Vec<u8>,
    /// A `Content-Length` sent with no body behind it.
    pub declared: Option<u64>,
    /// The body goes chunked, with no `Content-Length`.
    pub chunked: bool,
    pub credential: Credential,
    /// A time limit shorter than the fixture's.
    pub limit: Option<Duration>,
    /// The operation the request stands for, for its findings.
    pub operation: Option<String>,
}

impl Raw {
    /// A `POST` of `body` as `application/json` to the route of `operation`, with the valid credential.
    pub fn post(operation: &str, body: impl Into<Vec<u8>>) -> Raw {
        Raw {
            method: "POST".to_string(),
            target: atip::id::route("", operation),
            content_type: Some(atip::http::JSON.to_string()),
            body: body.into(),
            declared: None,
            chunked: false,
            credential: Credential::Valid,
            limit: None,
            operation: Some(operation.to_string()),
        }
    }
}

/// A server of one sequence: the process, where it listens, and what it printed.
struct Server {
    child: Child,
    origin: Origin,
    readers: Vec<JoinHandle<()>>,
}

impl Drop for Server {
    /// The process group goes, with whatever the server started in it.
    fn drop(&mut self) {
        platform::kill_group(&self.child);
        let _killed = self.child.kill();
        let _reaped = self.child.wait();
        for reader in self.readers.drain(..) {
            let _joined = reader.join();
        }
    }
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

/// What every request of a run shares: the runner, the `serve` entry and the credential.
struct Context<'a> {
    runner: &'a Runner,
    serve: &'a HttpServe,
    probe: Option<&'a Request>,
}

impl Context<'_> {
    /// Starts the server in the sequence at `root`: the binary with `serve.argv`, the fixture's variables (not in the
    /// empty state), `serve.env` and `env`; ready once its base URL is known and a `GET` of `serve.ready` answers.
    fn start(
        &self,
        root: &Path,
        env: &[(String, String)],
        empty: bool,
    ) -> Result<Server, RunError> {
        let serve = self.serve;
        let wants_port = serve
            .url
            .as_deref()
            .is_some_and(|url| url.contains("{port}"))
            || serve.argv.iter().any(|arg| arg.contains("{port}"))
            || serve.env.values().any(|value| value.contains("{port}"));
        let port = if wants_port {
            TcpListener::bind("127.0.0.1:0")
                .and_then(|listener| listener.local_addr())
                .map(|address| address.port().to_string())
                .map_err(|error| RunError::Scratch(format!("no free port: {error}")))?
        } else {
            String::new()
        };
        let fill = |text: &str| text.replace("{port}", &port);
        let mut call = Call::new(serve.argv.iter().map(|arg| fill(arg)));
        call.env = serve
            .env
            .iter()
            .map(|(name, value)| (name.clone(), fill(value)))
            .chain(env.iter().cloned())
            .collect();
        call.empty = empty;
        let mut command = self.runner.command(&call, root);
        command.stdout(Stdio::piped());
        let mut child = crate::exec::spawn(&mut command)
            .map_err(|error| RunError::Spawn(format!("the server: {error}")))?;
        let printed = Arc::new(Mutex::new(Vec::new()));
        let errors = Arc::new(Mutex::new(Vec::new()));
        let mut readers = Vec::new();
        if let Some(stdout) = child.stdout.take() {
            readers.push(collect(stdout, Arc::clone(&printed)));
        }
        if let Some(stderr) = child.stderr.take() {
            readers.push(collect(stderr, Arc::clone(&errors)));
        }
        let mut server = Server {
            child,
            origin: Origin {
                authority: String::new(),
                base: String::new(),
            },
            readers,
        };
        let started = Instant::now();
        let limit = self.runner.timeout();
        let mut origin = serve
            .url
            .as_deref()
            .and_then(|url| Origin::parse(&fill(url)));
        loop {
            if origin.is_none() {
                let text = String::from_utf8_lossy(
                    &printed.lock().unwrap_or_else(PoisonError::into_inner),
                )
                .into_owned();
                origin = Origin::find(&text);
            }
            if let Some(found) = &origin {
                let probe = Outgoing {
                    method: "GET".to_string(),
                    target: format!("{}{}", found.base, serve.ready),
                    headers: Vec::new(),
                    body: Vec::new(),
                    declared: None,
                    chunked: false,
                };
                let left = limit
                    .saturating_sub(started.elapsed())
                    .min(Duration::from_secs(2));
                if wire::send(
                    found,
                    &probe,
                    left.max(Duration::from_millis(50)),
                    Until::End,
                )
                .is_ok()
                {
                    server.origin = found.clone();
                    return Ok(server);
                }
            }
            if let Ok(Some(status)) = server.child.try_wait() {
                return Err(RunError::Spawn(format!(
                    "the server ended ({status}) before it was ready: {}",
                    tail(&errors)
                )));
            }
            if started.elapsed() >= limit {
                let waited = if origin.is_some() {
                    format!("its GET {} answered nothing", serve.ready)
                } else {
                    "it printed no http:// URL".to_string()
                };
                return Err(RunError::Spawn(format!(
                    "the server was not ready within {} s: {waited}: {}",
                    limit.as_secs(),
                    tail(&errors)
                )));
            }
            thread::sleep(Duration::from_millis(25));
        }
    }

    /// The credential headers `credential` asks for.
    fn credential(&self, credential: Credential) -> Vec<(String, String)> {
        match credential {
            Credential::Absent => Vec::new(),
            Credential::Valid => self
                .serve
                .credentials
                .iter()
                .map(|(name, value)| (name.clone(), value.clone()))
                .collect(),
            Credential::Invalid => self
                .serve
                .credentials
                .iter()
                .map(|(name, value)| (name.clone(), format!("{value}-invalid")))
                .collect(),
        }
    }

    /// The rendering of `request` by Table T9 under `origin`.
    fn outgoing(&self, origin: &Origin, request: &Request) -> Outgoing {
        let target = if request.operation.is_empty() {
            format!("{}/", origin.base)
        } else {
            atip::id::route(&origin.base, &request.operation)
        };
        let mut headers = vec![("Content-Type".to_string(), atip::http::JSON.to_string())];
        headers.extend(self.credential(Credential::Valid));
        Outgoing {
            method: "POST".to_string(),
            target,
            headers,
            body: Value::Object(request.arguments.clone())
                .to_string()
                .into_bytes(),
            declared: None,
            chunked: false,
        }
    }

    /// Sends `outgoing` to `server` within `limit`.
    fn exchange(
        &self,
        server: &Server,
        outgoing: Outgoing,
        limit: Duration,
        until: Until,
        rendered: bool,
    ) -> Exchange {
        let started = Instant::now();
        let sent = wire::send(&server.origin, &outgoing, limit, until);
        let elapsed = started.elapsed();
        let (response, error) = match sent {
            Ok(response) => (Some(response), None),
            Err(error) => (None, Some(error)),
        };
        let timed_out =
            elapsed >= limit && response.as_ref().is_none_or(|response| !response.complete);
        Exchange {
            request: outgoing,
            response,
            error,
            timed_out,
            rendered,
            elapsed,
        }
    }

    /// The answer of an exchange for the request `operation` with `arguments`.
    fn answer(
        operation: Option<String>,
        arguments: Map<String, Value>,
        exchange: Exchange,
        sequence: usize,
    ) -> Answer {
        let documents = exchange.response.as_ref().map_or_default(documents);
        Answer {
            operation,
            arguments,
            batch: None,
            documents,
            transport: Transport::Http(Box::new(exchange)),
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
        let until = if request.served {
            Until::FirstEvent
        } else {
            Until::End
        };
        let outgoing = self.outgoing(&server.origin, request);
        let exchange = self.exchange(server, outgoing, self.runner.timeout(), until, true);
        let operation = (!request.operation.is_empty()).then(|| request.operation.clone());
        let mut answer = Self::answer(operation, request.arguments.clone(), exchange, number);
        if let Some(before) = before {
            // The empty state is measured whatever the answer, as on the CLI: `schema` writes nothing (core 12.2.1).
            if answer.refused() || request.measure || request.state == State::Empty {
                answer.changes = changed(&before, &self.runner.snapshot(number)?);
            }
            if answer.refused() {
                if let Some(probe) = self.probe {
                    let outgoing = self.outgoing(&server.origin, probe);
                    let probed =
                        self.exchange(server, outgoing, self.runner.timeout(), Until::End, true);
                    answer.remote_after = probed
                        .response
                        .as_ref()
                        .and_then(|response| serde_json::from_slice::<Value>(&response.body).ok())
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
        let server = self.start(&root, &request.env, request.state == State::Empty)?;
        let answer = self.send_in(&server, number, request, true)?;
        Ok((answer, server))
    }
}

/// The HTTP driver over one binary and one fixture.
pub struct HttpDriver {
    runner: Runner,
    serve: HttpServe,
    probe: Option<Request>,
    /// The servers still running, by sequence: the kept ones, the shared one, and the last one until the next request.
    servers: BTreeMap<usize, Server>,
    kept: BTreeSet<usize>,
    shared: Option<usize>,
}

impl std::fmt::Debug for HttpDriver {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("HttpDriver")
            .field("servers", &self.servers.keys().collect::<Vec<_>>())
            .finish_non_exhaustive()
    }
}

impl Drop for HttpDriver {
    /// Every server is stopped before the runner removes the copies they run in.
    fn drop(&mut self) {
        self.servers.clear();
    }
}

impl HttpDriver {
    /// The driver of `bin`: runs the fixture's `prepare` programs into the template, then its `setup` requests through a
    /// server started there, with up to `jobs` sequences at once.
    ///
    /// # Errors
    /// When the fixture has no `serve` entry, a `prepare` program or a `setup` request fails, the server cannot be
    /// started, or the scratch space cannot be made.
    pub fn new(bin: &Path, fixture: &Fixture, jobs: usize) -> Result<Self, RunError> {
        let serve = fixture.serve.http.clone().ok_or_else(|| {
            RunError::Fixture(
                "the HTTP binding starts the tool as a server: the fixture needs a serve.http entry"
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
        if !fixture.setup.is_empty() {
            let template = runner.template_root().to_path_buf();
            let context = Context {
                runner: &runner,
                serve: &serve,
                probe: None,
            };
            let server = context.start(&template, &[], false)?;
            for invocation in &fixture.setup {
                let request = Request::step(&invocation.step());
                let outgoing = context.outgoing(&server.origin, &request);
                let exchange =
                    context.exchange(&server, outgoing, runner.timeout(), Until::End, true);
                let answer =
                    Context::answer(Some(request.operation), request.arguments, exchange, 0);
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
        }
    }

    /// Stops the servers of the sequences no later request continues: a new request is starting.
    fn settle(&mut self) {
        let keep: BTreeSet<usize> = self.kept.iter().copied().chain(self.shared).collect();
        self.servers.retain(|number, _| keep.contains(number));
    }

    /// The fixture's time limit of one request.
    pub fn timeout(&self) -> Duration {
        self.runner.timeout()
    }

    /// Whether the fixture gives the headers of a credential.
    pub fn has_credentials(&self) -> bool {
        !self.serve.credentials.is_empty()
    }

    /// The operations that answer a request without a caller, as the fixture says.
    pub fn open(&self) -> &[String] {
        &self.serve.open
    }

    /// The server of the shared sequence, started at the first request that needs it.
    fn shared_server(&mut self) -> Result<usize, RunError> {
        let (number, root, _) = self.runner.shared_sequence()?;
        if !self.servers.contains_key(&number) {
            let server = self.context().start(&root, &[], false)?;
            self.servers.insert(number, server);
        }
        self.shared = Some(number);
        Ok(number)
    }

    /// Sends `raw` in `state` (a fresh copy, or the shared one): the request the rendering never makes, as it is.
    ///
    /// # Errors
    /// As [`Driver::send`].
    pub fn send_raw(&mut self, raw: &Raw, state: State) -> Result<Rc<Answer>, RunError> {
        let number = if state == State::Shared {
            self.shared_server()?
        } else {
            self.settle();
            let (number, root) = self.runner.open(false)?;
            let server = self.context().start(&root, &[], false)?;
            self.servers.insert(number, server);
            number
        };
        let context = self.context();
        let server = &self.servers[&number];
        let mut headers: Vec<(String, String)> = raw
            .content_type
            .iter()
            .map(|media| ("Content-Type".to_string(), media.clone()))
            .collect();
        headers.extend(context.credential(raw.credential));
        let outgoing = Outgoing {
            method: raw.method.clone(),
            target: format!("{}{}", server.origin.base, raw.target),
            headers,
            body: raw.body.clone(),
            declared: raw.declared,
            chunked: raw.chunked,
        };
        let measured = state != State::Shared;
        let before = if measured {
            Some(self.runner.snapshot(number)?)
        } else {
            None
        };
        let limit = raw.limit.unwrap_or_else(|| self.runner.timeout());
        let exchange = context.exchange(server, outgoing, limit, Until::End, false);
        let arguments = serde_json::from_slice::<Value>(&raw.body)
            .ok()
            .and_then(|body| body.as_object().cloned())
            .unwrap_or_default();
        let mut answer = Context::answer(raw.operation.clone(), arguments, exchange, number);
        if let Some(before) = before {
            if answer.refused() {
                answer.changes = changed(&before, &self.runner.snapshot(number)?);
            }
        }
        Ok(Rc::new(answer))
    }
}

impl Driver for HttpDriver {
    fn binding(&self) -> atip::Binding {
        atip::Binding::Http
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
        let server = context.start(&root, &request.env, request.state == State::Empty)?;
        let answer = context.send_in(&server, number, request, true)?;
        self.servers.insert(number, server);
        Ok(Rc::new(answer))
    }

    fn send_many(&mut self, requests: &[Request]) -> Result<Vec<Rc<Answer>>, RunError> {
        self.settle();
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
        let server = context.start(&root, &env, false)?;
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

    /// Table T3 on HTTP (HTTP binding 4.1): a success is `200` or `202`, a failure `4xx` or `5xx`. Which status within
    /// the class is `L0.http-status`'s and `L2.http-accepted`'s; an event stream's `200` is `L2.http-sse`'s.
    fn outcome_problems(&self, answer: &Answer) -> Vec<String> {
        let Some(response) = answer
            .http()
            .and_then(|exchange| exchange.response.as_ref())
        else {
            return Vec::new();
        };
        if response.is_event_stream() {
            return Vec::new();
        }
        let Some(ok) = answer.ok() else {
            return Vec::new();
        };
        let status = response.status;
        let success = matches!(status, 200 | 202);
        let failure = (400..600).contains(&status);
        if ok && !success {
            vec![format!(
                "status {status} with ok: Table T3 makes a success 200, or 202 for accepted work"
            )]
        } else if !ok && !failure {
            vec![format!(
                "status {status} with {}: Table T3 makes a failure a 4xx or 5xx status",
                answer.outcome_words()
            )]
        } else {
            Vec::new()
        }
    }

    fn http(&mut self) -> Option<&mut HttpDriver> {
        Some(self)
    }
}

#[cfg(test)]
mod tests {
    use super::documents;
    use crate::wire::Response;

    fn response(content_type: &str, body: &str) -> Response {
        Response {
            status: 200,
            headers: vec![("content-type".into(), content_type.into())],
            body: body.as_bytes().to_vec(),
            complete: true,
        }
    }

    #[test]
    fn a_body_is_one_document_and_an_event_stream_one_per_event() {
        assert_eq!(
            documents(&response("application/json", r#"{"ok":true}"#)).len(),
            1
        );
        assert!(documents(&response("application/json", "{} {}")).is_empty());
        let stream =
            "event: start\ndata: {\"type\":\"start\"}\n\nevent: end\ndata: {\"type\":\"end\"}\n\n";
        assert_eq!(documents(&response("text/event-stream", stream)).len(), 2);
    }
}
